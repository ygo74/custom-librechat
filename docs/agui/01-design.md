# Conception : endpoints AG-UI autonomes

Plan approuvé par le demandeur. Base : `custom/stable`, LibreChat v0.8.9.
Référence étudiée : SirCypkowskyy/LibreChat, commit
`060644b70c0a075934364f5a7645ccc881883e35`. Aucune fusion de ce fork.

## Configuration et identité

`endpoints.agui` est une liste stricte, déclarée seulement dans le YAML de
déploiement. Chaque entrée a un `id` stable, un `name`, une `url`, une
authentification exclusive et des limites configurables. Le sélecteur utilise
`endpoint: agui`, `model: <id>` : le modèle est ici l'identité de l'agent distant,
sans modèle LLM ni `agent_id` LibreChat. Un renommage conserve l'id ; un changement
de destination ou de contrat invalide la continuation suspendue.

```yaml
endpoints:
  agui:
    - id: compliance
      name: Compliance Agent
      url: https://agents.internal/compliance
      discoveryUrl: https://agents.internal/compliance/authorization
      allowedAddresses: ['agents.internal:443']
      auth:
        mode: obo
        tokenUrl: https://keycloak.internal/realms/company/protocol/openid-connect/token
        clientId: librechat
        clientSecret: '${AGUI_CLIENT_SECRET}'
        audience: compliance
        scopes: ['agent:run']
    - id: shared
      name: Shared Agent
      url: https://agents.internal/shared
      allowedAddresses: ['agents.internal:443']
      auth:
        mode: api_key
        apiKey: '${SHARED_AGENT_KEY}'
      # Omission : tous les utilisateurs authentifiés.
      visibility:
        roles: ['ADMIN']
```

Les clés et secrets sont uniquement des références exactes à des variables
d'environnement ; aucune expansion de placeholders dans les URLs. Les overrides
DB/utilisateur sont refusés pour ce bloc. Les lecteurs utilisent la configuration
de déploiement (`baseOnly`), jamais une entrée fournie dans la requête.

## Authentification et visibilité

`user_token` utilise le fournisseur de session OpenID existant avec le jeton
d'accès, jamais le JWT de session LibreChat. `api_key` utilise la clé serveur et
partage l'agent par défaut. `visibility.roles`, si présent, restreint également
les routes de run/reprise, avec le rôle authentifié côté serveur.

`obo` ajoute un profil RFC 8693 indépendant du dialecte Entra MCP. Le POST au
token endpoint contient `grant_type=urn:ietf:params:oauth:grant-type:token-exchange`,
`subject_token_type=urn:ietf:params:oauth:token-type:access_token`, le jeton
utilisateur, `requested_token_type`, audience et scopes explicites. Keycloak
26.5.6 doit être configuré pour autoriser cet échange. LibreChat exige le `sub`
utilisateur préservé, `act.sub` égal au client agissant, l'audience et les scopes
demandés, ainsi qu'une expiration valide. Il ne fabrique pas de claims. Le profil
Keycloak nécessite un mapper explicite pour `act` ; voir le guide et la fixture.
L'agent valide la signature et l'issuer. Un échec arrête l'opération sans repli.

Le cache des échanges est injecté, borné par `expires_in`, avec marge de sécurité.
Clé : identité/tenant, configuration et hash du jeton source. Les échanges
simultanés identiques sont regroupés. Aucun secret n'apparaît dans une clé lisible,
un log, une projection client ou une erreur.

Pour `user_token`/`obo`, `discoveryUrl` est obligatoire. GET authentifié sans
conversation ; `200 {"authorized":true}` autorise, false/401/403 refuse.
Erreur/timeout/réponse invalide masque l'agent. Cache séparé par identité,
configuration et contexte de jeton, TTL positif/négatif configurables et bornés
par l'expiration. Les pannes ne deviennent pas des refus durables. `api_key`
n'impose pas cette sonde individuelle.

La même projection autorisée alimente endpoints et catalogue. Aucun agent
accessible : absence d'`agui`. Aucun repli vers une liste configurée après un
refus. Les contrôles sont répétés au run et à la reprise ; la visibilité ne
remplace pas l'autorisation distante. Un refus invalide la découverte en cache.

## Streaming, persistance et HITL

Route dédiée `POST /api/agui/chat`, ACK de génération, puis transport SSE
LibreChat existant. Les contrôles de propriétaire/tenant, de termes acceptés,
de modération et de limites s'appliquent. La génération utilise le gestionnaire
existant, sans initialisation d'un agent ou d'un graphe local.

| Événement AG-UI                 | Projection LibreChat                                        |
| ------------------------------- | ----------------------------------------------------------- |
| RUN_STARTED                     | Validation du thread/run attendu                            |
| TEXT_MESSAGE_START/CONTENT/END  | Parties texte, streaming par index                          |
| TOOL_CALL_START/ARGS/END        | Partie outil ; END termine les arguments, pas l'exécution   |
| TOOL_CALL_RESULT                | Résultat de l'outil                                         |
| RUN_ERROR                       | Erreur locale stable, sans texte brut distant               |
| RUN_FINISHED                    | Succès, ou suspension lorsqu'une interruption est présente  |
| CUSTOM librechat.ui.resource.v1 | Ressource `ui://` liée à un outil, renderer MCP-UI existant |

Le parseur SSE borne chaque frame et le contenu total, gère les frontières de
chunks UTF-8/CRLF, refuse les séquences incohérentes et exige un terminal. Les
requêtes interdisent les redirections et utilisent la protection SSRF à la
connexion DNS, y compris pour la découverte et l'échange de jetons.

Le contrat d'interruption a été vérifié sur une fixture réelle MAF Python :
`agent-framework-core 1.27.0`, SDK AG-UI `1.8.2`, protocole `1.0.0`. Le profil pydantic-ai du fork (`outcome.interrupts`,
`resume[]`) ne prouve pas sa compatibilité MAF. Chaque interruption doit désigner
un outil connu, ses vrais arguments et les décisions permises. Une décision
partielle, dupliquée, inconnue ou une édition JSON invalide est refusée.

La continuation serveur contient thread, interruptions, messages, identité
d'endpoint et empreinte de configuration, sans jeton. Sauvegarder la réponse
inachevée avant de publier la carte existante. La connexion distante se ferme à
l'interruption. `POST /api/agui/chat/resume` authentifie à nouveau, vérifie
propriétaire/tenant/action/expiration/configuration, gagne une transition atomique
unique, puis émet une nouvelle requête distante. Aucune longue connexion distante
n'attend l'utilisateur. L'agent conserve l'état ; LibreChat conserve la
continuation via le stockage de génération partagé existant.

## Validation et limites

Tests : SSE simulé succès/erreur/pause/reprise, trois authentifications et échecs,
cache isolé, visibilité/rôles, endpoint absent, URLs non résolues, configuration
utilisateur rejetée, SSRF, décisions complètes et concurrence. Tests de composants
pour sélecteur et transport d'approbation ; builds, typechecks et linters ciblés.

Un essai MAF Python/.NET et Keycloak local est distinct des tests simulés. Il
exige une fixture exécutable et la configuration de l'IdP ; aucun résultat réel
ne sera revendiqué sans exécution. Questions interactives, callbacks UI typés,
gestion des pièces jointes et reprises après perte de l'état distant doivent
être explicitement documentés selon le contrat effectivement vérifié.
