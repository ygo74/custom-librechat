# AG-UI dans LibreChat custom

Cette intégration expose des agents externes sous **AG-UI** dans le sélecteur,
sans créer d'agent LibreChat. `model` contient l'identifiant de l'agent distant.
Lire [la reconnaissance](00-findings.md), [la conception](01-design.md) et
[les validations et écarts](02-validation.md).

## Configuration de déploiement

Ajouter au `librechat.yaml` et redémarrer LibreChat. Si `ENDPOINTS` est défini,
inclure `agui`. Les changements YAML ne nécessitent pas de reconstruire une image
qui contient déjà cette intégration.

```yaml
endpoints:
  agui:
    - id: shared
      name: Shared Agent
      url: https://agents.internal/shared
      allowedAddresses: ['agents.internal:443']
      auth:
        mode: api_key
        apiKey: '${SHARED_AGENT_KEY}'
      # Facultatif : sans restriction, visible par tous les utilisateurs connectés.
      # visibility:
      #   roles: ['ADMIN']
    - id: compliance
      name: Compliance Agent
      url: https://agents.internal/compliance
      discoveryUrl: https://agents.internal/compliance/authorization
      allowedAddresses: ['agents.internal:443', 'keycloak.internal:443']
      auth:
        mode: obo
        tokenUrl: https://keycloak.internal/realms/company/protocol/openid-connect/token
        clientId: librechat
        clientSecret: '${AGUI_CLIENT_SECRET}'
        audience: compliance
        scopes: ['agent:run']
```

Les secrets sont des références `${NOM}` exactes à l'environnement du serveur.
Les clés en clair et les placeholders dans les URLs sont refusés. Aucune
configuration d'endpoint utilisateur n'est admise. `allowedAddresses` autorise
les destinations internes pour la protection SSRF existante, y compris l'IdP.
Les redirections HTTP sont interdites.

Pour transmettre directement le jeton d'accès OpenID de l'utilisateur, utiliser
`auth: { mode: user_token }`. Ce mode exige aussi `discoveryUrl`. Le JWT de
session LibreChat n'est jamais transmis à l'agent.

## Visibilité par utilisateur

En `user_token` et `obo`, `discoveryUrl` doit accepter un GET authentifié avec
`Authorization: Bearer <jeton>` et répondre `200 {"authorized":true}`.
`false`, 401, 403, panne, timeout ou réponse invalide masquent l'agent. Sans agent
autorisé, AG-UI disparaît du sélecteur. Les pré-réglages interdits sont filtrés.
La sonde est un contrat de cette intégration à implémenter côté service externe.

En `api_key`, l'agent est partagé par défaut sans sonde individuelle.
`visibility.roles` restreint localement sélecteur, run et reprise. Les modes
utilisateur sondent à nouveau avant chaque run/reprise. L'agent doit contrôler
les droits à chaque requête : la visibilité est une optimisation d'affichage.

## Keycloak et OBO

Cible : **Keycloak 26.5.6**. Activer Standard Token Exchange pour le client
confidentiel LibreChat et autoriser audience et scopes. Le profil exige un JWT
avec `sub` préservé, audience et scopes demandés, expiration et `act.sub` égal au
`clientId` agissant pour l'utilisateur. L'agent vérifie lui-même signature,
issuer, expiration et droits. LibreChat ne synthétise pas de claims.

Keycloak n'ajoute pas `act` automatiquement dans le scénario testé. Configurer
un mapper IdP adapté. Le sujet doit être émis par le scope standard `basic` ou un mapper de sujet.
La fixture minimale utilise un mapper de propriété utilisateur `id` vers `sub`.
Elle utilise aussi un mapper **Hardcoded claim**
`act.sub=librechat`, type String, sur un client de test dédié. Adapter ce profil
à l'acteur réel si plusieurs clients échangent des jetons. Tout échange échoué
ou claim incorrect arrête la requête sans repli. Le cache est isolé par
utilisateur/tenant/configuration/jeton et expire avant les jetons concernés.

## HITL et widgets

Le service reçoit des runs AG-UI avec `threadId`, `runId`, `messages`, `tools`,
`context`, `state`, `forwardedProps`. À l'interruption, il termine son run par :

```json
{
  "type": "RUN_FINISHED",
  "threadId": "...",
  "runId": "...",
  "outcome": { "type": "interrupt", "interrupts": [{ "id": "approval-1", "toolCallId": "call-1" }] }
}
```

Chaque interruption désigne un outil annoncé par `TOOL_CALL_START/ARGS/END`.
LibreChat sauvegarde la réponse avant la carte native. La connexion distante
se ferme au terminal. Approuver/rejeter/éditer produit une nouvelle requête,
même `threadId`, nouveau `runId`, `availableInterrupts` et `resume`.
L'agent conserve l'état ; la continuation est conservée côté serveur LibreChat.
Une décision partielle, dupliquée ou périmée est refusée. Changer la configuration
d'un endpoint invalide ses continuations suspendues.

MAF Python utilise `agent-framework-core==1.27.0`, `agent-framework-ag-ui==1.8.2`
et `ag-ui-protocol==1.0.0` (numérotations distinctes). Configurer l'outil avec
`approval_mode="always_require"` et `AgentFrameworkAgent(require_confirmation=False)`.
Cela désactive l'ancien outil synthétique `confirm_changes` tout en conservant
l'approbation native MAF.

Avec `uiResources: true`, `CUSTOM` nommé `librechat.ui.resource.v1` accepte
`{resourceId,uri,mimeType,text,toolCallId}`, URI `ui://`, MIME `text/html`.
La ressource doit être liée à un outil connu ; rendu MCP-UI existant.
Le déploiement doit aussi autoriser le HTML historique dans sa politique MCP Apps.
Questions utilisateur, callbacks applicatifs des widgets, fichiers joints et
régénération sont hors v1.

| Option               | Défaut   |
| -------------------- | -------- |
| `timeoutMs`          | 120000   |
| `discoveryTimeoutMs` | 5000     |
| `discoveryTtlMs`     | 30000    |
| `denialTtlMs`        | 5000     |
| `maxEventBytes`      | 1048576  |
| `maxRunBytes`        | 16777216 |
| `approvalTimeoutMs`  | 3600000  |
| `uiResources`        | false    |

## Fixtures reproductibles

Après installation des dépendances et build des packages, depuis la racine :

```bash
python3 -m venv /tmp/librechat-agui-maf-venv
/tmp/librechat-agui-maf-venv/bin/pip install agent-framework-core==1.27.0 agent-framework-ag-ui==1.8.2 ag-ui-protocol==1.0.0
/tmp/librechat-agui-maf-venv/bin/python docs/agui/fixtures/maf_python.py

podman run --rm -d --name librechat-agui-keycloak-test \
  -p 127.0.0.1:18180:8080 \
  -v "$PWD/docs/agui/fixtures/keycloak-realm.json:/opt/keycloak/data/import/agui-test-realm.json:ro,Z" \
  quay.io/keycloak/keycloak:26.5.6 start-dev --import-realm
# Attendre le démarrage et l'import du realm avant la sonde.
node docs/agui/fixtures/keycloak_obo.cjs
podman stop librechat-agui-keycloak-test
```

MAF emploie le framework et un outil réels avec un modèle simulé, sans clé LLM.
Les JSONL contiennent les événements capturés. Le realm contient uniquement des
comptes et secrets de test locaux ; ne pas l'importer dans l'IdP d'entreprise.
