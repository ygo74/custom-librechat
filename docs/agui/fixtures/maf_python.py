"""Capture real MAF approval events with a deterministic model and a real tool.

Requires agent-framework-core==1.27.0, agent-framework-ag-ui==1.8.2,
ag-ui-protocol==1.0.0. No external model service or secret is needed.
"""
import asyncio
import json
from pathlib import Path

from agent_framework import (
    Agent, BaseChatClient, ChatResponse, ChatResponseUpdate, Content, ResponseStream, tool, FunctionInvocationLayer,
)
from agent_framework_ag_ui import AgentFrameworkAgent


class ScriptedClient(FunctionInvocationLayer, BaseChatClient):
    """Mock only model I/O; MAF owns the approval and actual tool invocation."""

    def __init__(self):
        super().__init__()
        self.calls = 0

    def _inner_get_response(self, *, messages, stream, options, **kwargs):
        self.calls += 1
        call = self.calls

        async def updates():
            contents = [Content.from_function_call("send-call", "send_email", arguments='{"to":"alice"}')]
            if call > 1:
                contents = [Content.from_text("Email sent.")]
            yield ChatResponseUpdate(role="assistant", message_id=f"model-{call}", contents=contents)

        if stream:
            return ResponseStream(updates(), finalizer=ChatResponse.from_updates)

        async def response():
            return ChatResponse.from_updates([update async for update in updates()])
        return response()


async def capture():
    executions = []

    @tool(approval_mode="always_require")
    async def send_email(to: str) -> str:
        """Send an email to the requested recipient."""
        executions.append(to)
        return f"Sent to {to}"

    adapter = AgentFrameworkAgent(Agent(client=ScriptedClient(), tools=[send_email], name="Approval fixture"), require_confirmation=False)
    common = {
        "threadId": "fixture-thread", "messages": [{"id": "user", "role": "user", "content": "Send email"}],
        "tools": [], "context": [], "state": {}, "forwardedProps": {},
    }
    first = [event.model_dump(mode="json", by_alias=True, exclude_none=True)
             async for event in adapter.run({**common, "runId": "fixture-run-1"})]
    assert not executions, "Tool executed before approval"
    finished = next(event for event in first if event["type"] == "RUN_FINISHED")
    interrupts = finished["outcome"]["interrupts"]
    assert interrupts, "MAF did not emit an approval interrupt"
    second = [event.model_dump(mode="json", by_alias=True, exclude_none=True)
              async for event in adapter.run({
                  **common, "runId": "fixture-run-2", "availableInterrupts": interrupts,
                  "resume": [{"interruptId": item["id"], "status": "resolved", "payload": {"approved": True}}
                             for item in interrupts],
              })]
    assert executions == ["alice"], (executions, second)
    assert not any(event["type"] == "RUN_ERROR" for event in first + second), (first, second)
    folder = Path(__file__).parent
    for name, events in [("maf-python-pause.jsonl", first), ("maf-python-resume.jsonl", second)]:
        (folder / name).write_text("".join(json.dumps(event, ensure_ascii=False) + "\n" for event in events))
    print(f"MAF: {len(first)} pause events, {len(second)} resume events; tool ran once after approval.")


if __name__ == "__main__":
    asyncio.run(capture())
