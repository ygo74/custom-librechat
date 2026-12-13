# Reconnaissance : endpoint AG-UI autonome

## Statut et périmètre

Étape 1 uniquement : lecture du code, inventaire des mécanismes et proposition de
plan. Aucun code applicatif, aucune dépendance, aucun schéma MongoDB et aucune
configuration de déploiement n'ont été modifiés. L'implémentation attend la
validation de cette note.

La préparation Git demandée a été effectuée : `git fetch --all`, checkout de
`custom/stable`, `git pull`, puis création de `feature/agui-endpoint`.
`custom/stable` n'a reçu aucune modification de cette mission. Aucun push, merge
du dépôt de référence ou cherry-pick n'a été effectué.

### Sources et convention de citation

Les références `L:chemin:ligne` et `R:chemin:ligne` désignent respectivement :

| Préfixe | Dossier examiné | Commit de référence |
| --- | --- | --- |
| `L` | `/data/repos/LibreChat` | `66bc2be8b7828dfda489be54ee05b2d916a3601c`, HEAD de `custom/stable` lors de la reconnaissance |
| `R` | `/data/repos/LibreChat-agui-reference` | `060644b70c0a075934364f5a7645ccc881883e35`, branche `agui-poc` |

Les chemins sont relatifs à ces dossiers ; les numéros sont les lignes réelles
des fichiers examinés. La référence est un clone séparé de
[SirCypkowskyy/LibreChat](https://github.com/SirCypkowskyy/LibreChat). Son URL de
push locale a été remplacée par une adresse inutilisable ; aucun fichier de son
arbre de travail n'a été modifié.

L'auteur présente son travail comme une illustration produite rapidement, pas
comme une architecture prête à intégrer : `R:README.md:10`. Sa documentation
annonce des captures réalisées avec `v0.8.8-rc3` et pydantic-ai ; cela ne constitue
pas une validation de notre base `v0.8.9` ni de MAF Python/.NET
(`R:docs/agui/README.md:8`).

### Précisions confirmées par le demandeur

- Framework cible : `agent-framework 1.27.0` pour l'intégration MAF.
- Version minimale de Keycloak : `26.5.6` (`keycloak:26.5.6`).
- L'agent distant sait gérer les interruptions, conserve son état et peut
  reprendre après une interruption.
- La visibilité par utilisateur fait désormais partie de la première version,
  sur demande explicite : seuls les agents autorisés apparaissent ; un endpoint
  sans agent accessible est absent du sélecteur. Cette exigence remplace le
  report initial en phase 2 et ne sera pas optionnelle pour un endpoint AG-UI.
- En mode `api_key`, le demandeur confirme que l'agent est partagé et visible
  par tous les utilisateurs authentifiés par défaut. Une restriction locale
  configurée par l'admin dans LibreChat pourra limiter cet accès ; ce mode
  n'exige pas de découverte distante par identité utilisateur.

Ces éléments sont des contraintes et capacités confirmées par le demandeur,
pas des résultats de tests réalisés pendant la reconnaissance. La version du
framework ne fixe pas à elle seule la version du SDK AG-UI effectivement utilisé
ni le format exact des requêtes et événements. Une fixture réelle reste à
capturer pour vérifier ces formats, l'édition/le rejet et le cycle de reprise.
La durée de conservation de l'état distant et sa survie aux redémarrages restent
à préciser.

## Conclusions principales

1. La référence **ne crée pas un type d'endpoint AG-UI**. Elle remplace l'exécution
   d'un agent LibreChat existant, trouvé par `agentId`. Ce raccordement et sa
   persistance ne conviennent pas à notre objectif.
2. Les enveloppes de streaming, les parties de messages, les cartes d'approbation
   et le cycle atomique `running → requires_action → running` sont réutilisables.
   Le contrôleur de reprise natif, en revanche, reste fortement lié aux agents
   et aux checkpoints LangGraph.
3. L'OBO MCP présent dans notre dépôt utilise le grant `jwt-bearer` avec
   `requested_token_use=on_behalf_of`, de type Entra. **Ce n'est pas RFC 8693.**
   Il possède déjà un cache et un mécanisme de regroupement des échanges
   simultanés. Un profil RFC 8693 pour Keycloak devra être ajouté séparément.
4. La configuration et la liste des endpoints peuvent déjà être résolues par
   utilisateur, rôle et tenant. La première version devra y intégrer une
   découverte authentifiée et un filtrage serveur par utilisateur. Aucun agent
   non autorisé, ni endpoint sans agent accessible, ne devra être exposé.
5. La protection des placeholders MCP comporte déjà des barrières contre les
   configurations utilisateur. Nous devons les conserver et éviter d'utiliser
   leur résolution générique pour une URL AG-UI.
6. La référence a des tests unitaires de traduction et d'interruption, mais pas
   de couverture dédiée identifiée pour la boucle complète HTTP/SSE,
   authentification, persistance et reprise après redémarrage.

## 1. Dépôt de référence

### 1.1 Configuration, enregistrement et résolution

Le bloc déclaré est `endpoints.agents.agui`, une liste de connexions.
`aguiConnectionSchema` impose `agentId` et `url`, et accepte `apiKeyEnv`,
`timeoutMs`, `maxEventBytes`, `uiResources` et `allowedAddresses`. L'objet est
strict ; le délai par défaut est 120 secondes, la limite d'événement 1 Mio et
le rendu de ressources est désactivé par défaut.

Sources : `R:packages/data-provider/src/config.ts:1245` et
`R:packages/data-provider/src/config.ts:1536`.

Le module est exporté par `R:packages/api/src/agents/index.ts:90`. Le raccordement
CJS enveloppe l'initialiseur natif avec `createAGUIInitializer`, lit les connexions
depuis `req.config`, injecte la lecture des variables d'environnement, le
gestionnaire de génération et les méthodes de stockage
(`R:api/server/services/Endpoints/agents/initialize.js:1899`).

À l'exécution, l'initialiseur attend `endpointOption.agent`, compare son identifiant
à chaque `connection.agentId`, puis construit `AGUIClient`. Sans correspondance,
il appelle l'initialiseur natif
(`R:packages/api/src/agents/agui/initialize.ts:83`). Le sélecteur affiche donc
l'agent LibreChat, avec ses ACL, pas une entrée AG-UI indépendante.

Ce lien apparaît aussi dans les données persistées : la conversation porte
`endpoint: 'agents'` et `agent_id`; la réponse porte `agentId`
(`R:packages/api/src/agents/agui/persistence.ts:40`,
`R:packages/api/src/agents/agui/persistence.ts:110`,
`R:packages/api/src/agents/agui/client.ts:343`). Il faut supprimer cette dépendance
dans notre conception, sans créer d'agent fictif.

### 1.2 Transport et mapping des événements

La chaîne est : transport SSE → validation → normalisation des identifiants →
traduction → réduction des parties → publication des enveloppes LibreChat.

- `R:packages/api/src/agents/agui/transport.ts:42` : framing SSE, commentaires,
  lignes `data:` multiples, LF/CRLF et plafond par événement.
- `R:packages/api/src/agents/agui/transport.ts:147` : POST JSON, timeout, annulation
  et refus des redirections. Le corps envoyé utilise notamment `thread_id` et
  `run_id`, comme le client de cette référence.
- `R:packages/api/src/agents/agui/validate.ts:59` : validation des champs par type
  d'événement ; les outcomes terminaux sont également contrôlés.
- `R:packages/api/src/agents/agui/normalize.ts:26` : restauration des identifiants
  omis dans les formes compactes.
- `R:packages/api/src/agents/agui/reduce.ts:147` : allocation unique des indices
  et construction des parties persistées.
- `R:packages/api/src/agents/agui/client.ts:261` : orchestration de la chaîne.

| Événement AG-UI | Effet dans la référence | Source |
| --- | --- | --- |
| `RUN_STARTED` | Identité du thread et du run dans l'état interne | `R:packages/api/src/agents/agui/translate.ts:62` |
| `RUN_FINISHED` | Succès, annulation ou interruption selon `outcome` | `R:packages/api/src/agents/agui/translate.ts:70` |
| `RUN_ERROR` | État d'erreur, puis fermeture des étapes et réponse en erreur | `R:packages/api/src/agents/agui/translate.ts:78` |
| Texte / raisonnement | Parties `text` / `think`, puis deltas de message | `R:packages/api/src/agents/agui/translate.ts:85`, `R:packages/api/src/agents/agui/events.ts:147` |
| `TOOL_CALL_START` / `ARGS` | Partie `tool_call`, étape et arguments progressifs | `R:packages/api/src/agents/agui/translate.ts:120`, `R:packages/api/src/agents/agui/events.ts:99` |
| `TOOL_CALL_END` | Fin des arguments, pas preuve d'exécution terminée | `R:packages/api/src/agents/agui/reduce.ts:213` |
| `TOOL_CALL_RESULT` | Résultat attaché au bon appel et étape terminée | `R:packages/api/src/agents/agui/events.ts:117` |
| `CUSTOM` reconnu | Ressource collectée pour une pièce jointe UI | `R:packages/api/src/agents/agui/translate.ts:210` |
| `STATE_SNAPSHOT` / `STATE_DELTA` | Signalés comme non pris en charge | `R:packages/api/src/agents/agui/translate.ts:199` |

Le publisher produit `on_run_step`, `on_message_delta`, `on_reasoning_delta`,
`on_run_step_delta`, `on_run_step_completed` et `on_run_step_closed` ; il attend
l'enregistrement de l'étape avant ses deltas
(`R:packages/api/src/agents/agui/events.ts:172`). Une étape en attente humaine
reste ouverte : `finish(null)` ne la ferme pas
(`R:packages/api/src/agents/agui/events.ts:62`).

L'historique suit les liens `parentMessageId`, plutôt que toutes les lignes de
la conversation, pour éviter de rejouer une branche abandonnée. Le raisonnement
et les ressources UI ne sont pas envoyés en historique
(`R:packages/api/src/agents/agui/history.spec.ts:35`,
`R:packages/api/src/agents/agui/history.spec.ts:86`).

### 1.3 Interruption, carte d'approbation et nouvelle requête

La référence reconnaît notamment `RUN_FINISHED.outcome.type === 'interrupt'`.
Le client finit de lire le flux, constate l'état interrompu et enregistre une
pause (`R:packages/api/src/agents/agui/client.ts:291`).

`toPendingAction` transforme les interruptions liées à un appel connu en
`payload.type: 'tool_approval'`, avec `action_requests`, arguments réels et
`review_configs`. Les décisions proposées sont `approve`, `reject`, `edit`
(`R:packages/api/src/agents/agui/interrupts.ts:137`). Une interruption sans
`toolCallId`, ou sans appel correspondant, n'est pas transformée en fausse carte.

La continuation est conservée sous `resumeContext.aguiContinuation` : thread,
run interrompu, interruptions, message et conversation, mais aussi `agentId`
(`R:packages/api/src/agents/agui/interrupts.ts:84`,
`R:packages/api/src/agents/agui/interrupts.ts:206`). La pause passe par
`GenerationJobManager.approvals.pause`, avec une barrière de persistance
(`R:packages/api/src/agents/agui/client.ts:417`). Le contrôleur natif persiste la
réponse inachevée et publie ensuite l'action attendue ; les mêmes composants de
conversation la rendent.

La route `/api/agents/chat/resume` restaure le contexte depuis le job dans
`req._resumeContext`, avant la construction du client
(`R:api/server/routes/agents/chat.js:48`). Les contrôles d'accès et de reprise
natifs restent appliqués.

`resumeCompletion` recharge le message interrompu, réutilise son identifiant et
le thread, mais génère un **nouveau run distant**. Elle appelle de nouveau le
transport HTTP ; elle ne maintient pas le flux AG-UI précédent pendant l'attente
humaine (`R:packages/api/src/agents/agui/client.ts:489`,
`R:packages/api/src/agents/agui/client.ts:569`). La connexion SSE du navigateur
au gestionnaire LibreChat est un mécanisme distinct de cette connexion distante.

| Décision LibreChat | Valeur de reprise envoyée par la référence |
| --- | --- |
| Approuver | `{ interruptId, status: 'resolved', payload: { approved: true } }` |
| Rejeter | `{ interruptId, status: 'cancelled' }` |
| Éditer | Réponse `resolved`, `approved: true`, avec `editedArgs` objet JSON |

Source : `R:packages/api/src/agents/agui/interrupts.ts:257`. Aucun accord n'est
inventé pour une décision manquante. Cependant, le helper peut omettre des
interruptions non décidées et le client accepte une liste de reprise non vide :
il faudra imposer notre contrat complet de validation avant de consommer l'action.

La référence annonce aussi `ask_user_question` comme outil frontend sur chaque
run. Un appel resté sans résultat après une fin réussie devient une question
native ; la réponse est renvoyée comme résultat d'outil dans le run suivant,
pas comme approbation (`R:packages/api/src/agents/agui/questions.ts:27`,
`R:packages/api/src/agents/agui/client.ts:301`,
`R:packages/api/src/agents/agui/client.ts:524`). Cette capacité est distincte du
HITL d'approbation indispensable à notre v1.

### 1.4 Événements `CUSTOM` et ressources `ui://`

Seul le nom `librechat.ui.resource.v1` est interprété
(`R:packages/api/src/agents/agui/types.ts:236`). Le payload doit contenir
`resourceId`, `uri`, `mimeType`, `text` et une URI commençant par `ui://`
(`R:packages/api/src/agents/agui/translate.ts:22`). Ce nom et ce payload sont
une convention de cette intégration, pas une prise en charge universelle des
événements `CUSTOM` de tous les frameworks.

Avec `uiResources: true`, les ressources deviennent des pièces jointes
`Tools.ui_resources`, liées au message, à la conversation et à un appel d'outil
existant. Une ressource sans liaison valide est écartée
(`R:packages/api/src/agents/agui/attachments.ts:9`,
`R:packages/api/src/agents/agui/client.ts:366`).

`ToolCallInfo` lit ces pièces jointes et affiche le carrousel existant
(`R:client/src/components/Chat/Messages/Content/ToolCallInfo.tsx:126`). Le renderer
limite le rendu au HTML pris en charge et retire les permissions de sandbox
fournies par le payload (`R:client/src/components/MCPUIResource/Renderer.tsx:26`).

Limite importante : `handleUIAction` convertit les boutons en texte envoyé dans
la conversation ; ce n'est pas un callback AG-UI typé
(`R:client/src/utils/index.ts:143`, `R:docs/agui/README.md:155`). Notre v1 peut
réutiliser le rendu sécurisé, mais ne doit pas présenter cette conversion comme
une exécution garantie d'action distante.

### 1.5 Authentification et sécurité du transport

`apiKeyEnv` est un **nom de variable d'environnement** lu côté serveur. Son absence,
lorsqu'elle est déclarée, fait échouer l'initialisation. Sans `apiKeyEnv`, la
référence permet un appel anonyme
(`R:packages/api/src/agents/agui/initialize.ts:128`). Le transport envoie la valeur
dans `Authorization: Bearer ...`
(`R:packages/api/src/agents/agui/transport.ts:159`).

Il s'agit d'un secret statique partagé par les appels utilisant cette connexion,
pas du jeton utilisateur ni d'un échange OBO. Aucun des trois modes demandés
n'est modélisé explicitement dans cette référence.

La destination est vérifiée par `validateEndpointURL` avant le POST et les
redirections sont refusées. Mais le `fetch` n'utilise pas de dispatcher avec
contrôle DNS à la connexion. Le précontrôle seul ne couvre pas le DNS rebinding.
De plus, le helper commun retourne « non privé » en cas d'erreur DNS
(`R:packages/api/src/auth/domain.ts:68`). Notre transport devra échouer en mode
fermé et vérifier la destination réelle au moment de la connexion.

Autre limite à ne pas reprendre : les messages d'erreur distants et certaines
exceptions deviennent des notes de conversation contenant leur texte brut
(`R:packages/api/src/agents/agui/client.ts:287`,
`R:packages/api/src/agents/agui/outcome.ts:35`). Le parser conserve également un
aperçu des payloads invalides (`R:packages/api/src/agents/agui/transport.ts:136`).
Notre intégration utilisera des codes et diagnostics nettoyés, sans jeton, clé,
en-tête, corps de requête ou erreur distante brute dans les logs et erreurs UI.

### 1.6 Tests présents et limites de preuve

Sept suites AG-UI dédiées ont été identifiées :

| Suite | Couverture lue |
| --- | --- |
| `R:packages/api/src/agents/agui/validate.spec.ts:4` | Champs, types, outcomes terminaux et JSON Patch |
| `R:packages/api/src/agents/agui/translate.spec.ts:46` | Traduction et flux enregistré pydantic-ai |
| `R:packages/api/src/agents/agui/reduce.spec.ts:33` | Normalisation, parties, outils, ressources et premier état terminal |
| `R:packages/api/src/agents/agui/events.spec.ts:197` | Enveloppes et maintien ouvert d'un outil en attente humaine |
| `R:packages/api/src/agents/agui/history.spec.ts:22` | Historique par branche, appels/résultats, exclusion du raisonnement/UI |
| `R:packages/api/src/agents/agui/interrupts.spec.ts:24` | Carte, continuation, expiration, approve/reject/edit et refus d'une décision absente |
| `R:packages/api/src/agents/agui/questions.spec.ts:49` | Détection des questions, formulaire et résultat de réponse |

La fixture est `R:packages/api/src/agents/agui/__fixtures__/pydantic-ai-scripted.jsonl:1`.
Les captures décrivent des essais manuels par l'auteur, pas des tests automatiques
de notre intégration.

Aucune suite AG-UI dédiée au transport HTTP/SSE complet, à `AGUIClient`, à
l'initialiseur, aux modes d'authentification, à la persistance réelle ou à une
reprise multi-processus n'a été identifiée. Les suites natives ne démontrent pas
à elles seules la couverture de ce raccordement. Aucun test de cette référence
n'a été exécuté pendant cette reconnaissance ; aucun résultat vert n'est revendiqué.

### 1.7 Points de contact avec le cœur

Inventaire établi avec `git diff --name-status 7b645f4eaf9a2fdefc386768b212e134c1301161..060644b70c0a075934364f5a7645ccc881883e35`,
depuis le parent du premier commit AG-UI de cette série. Tous les fichiers
préexistants modifiés sont :

| Fichier | Changement |
| --- | --- |
| `R:README.md:1` | Présentation du fork et de son architecture |
| `R:packages/data-provider/src/config.ts:1245` | Schéma des liaisons sous `endpoints.agents.agui` |
| `R:packages/api/src/agents/index.ts:90` | Export de l'adaptateur |
| `R:api/server/services/Endpoints/agents/initialize.js:1899` | Sélection de l'adaptateur, services injectés |
| `R:api/server/routes/agents/chat.js:58` | Conservation du contexte spécifique de reprise sur la requête |

Les autres ajouts de cette série sont le module `packages/api/src/agents/agui`,
ses tests/fixture, et la documentation/captures `docs/agui`. Aucun composant
frontend préexistant n'a été modifié par cette série.

## 2. Notre dépôt LibreChat

### 2.1 Endpoints custom et validation

`endpointSchema` définit notamment `name`, `apiKey`, `baseURL`, `models`, `headers`
et les paramètres custom ; un nom ne peut pas être un endpoint natif
(`L:packages/data-provider/src/config.ts:2574`). Le bloc YAML custom utilise
cependant `z.array(endpointSchema.partial())`
(`L:packages/data-provider/src/config.ts:4453`). L'objet `endpoints` est strict
et n'accepte actuellement aucune clé `agui`
(`L:packages/data-provider/src/config.ts:5100`).

**Un endpoint custom incomplet peut être ignoré silencieusement.**
`isServedCustomEndpoint` vérifie la présence de `baseURL`, `apiKey`, `name`,
`models` et `models.fetch` ou `models.default`. `resolveServedCustomEndpoints`
n'ajoute que les entrées satisfaisant ce prédicat, sans log d'erreur
(`L:packages/api/src/endpoints/custom/config.ts:117`,
`L:packages/api/src/endpoints/custom/config.ts:134`). Les noms sont normalisés,
et la dernière définition servie du même nom gagne.

Il faut distinguer ce filtrage d'une **erreur de schéma globale** : le loader
journalise l'échec et quitte au démarrage, sauf bypass explicite ; un reload
invalide est refusé (`L:packages/api/src/app/loader.ts:302`,
`L:packages/api/src/app/loader.ts:318`, `L:packages/api/src/app/loader.ts:350`).
Il serait donc inexact de dire que toute configuration invalide est ignorée.
Le futur bloc AG-UI doit être complet et strict, avec un diagnostic sûr et
explicite, plutôt que reproduire le filtrage des entrées custom partielles.

### 2.2 OBO MCP : dialecte, réutilisation et cache

Le service effectuant réellement l'échange est
`L:api/server/services/OboTokenService.js:97`. Il envoie :

```text
grant_type = urn:ietf:params:oauth:grant-type:jwt-bearer
assertion = access_token utilisateur
requested_token_use = on_behalf_of
scope = scopes configurés
```

Il s'appuie sur `getOpenIdConfig()` et `openid-client`. Il n'envoie ni
`grant_type=...:token-exchange`, ni `subject_token`, ni audience dédiée. Le type
MCP `OboConfig` ne contient que `scopes`
(`L:packages/api/src/mcp/oauth/obo.ts:13`). Les scopes ne sont pas une audience.
L'assertion initiale « OBO MCP RFC 8693 avec Keycloak » n'est donc pas confirmée
par le code examiné.

Le service possède :

- Un cache `CacheKeys.OPENID_EXCHANGED_TOKENS`, obtenu par `getLogStores`
  (`L:api/server/services/OboTokenService.js:192`).
- Une clé associant identité authentifiée, scopes et hash SHA-256 de l'assertion
  (`L:api/server/services/OboTokenService.js:84`).
- Une expiration normalisée et un TTL avec marge avant expiration
  (`L:api/server/services/OboTokenService.js:132`).
- Une map d'échanges en vol pour regrouper les appels concurrents identiques
  (`L:api/server/services/OboTokenService.js:32`,
  `L:api/server/services/OboTokenService.js:206`). Cette map est locale au processus.

`resolveOboToken` reçoit un fournisseur de jetons OpenID vivants et un resolver
injecté, contrôle le jeton et l'expiration, puis échoue si l'échange ne fournit
pas de credential utilisable (`L:packages/api/src/mcp/oauth/obo.ts:293`).
`api/server/services/MCP.js` injecte le service d'échange
(`L:api/server/services/MCP.js:1412`).

Le fournisseur de session est déjà utilisable hors MCP via l'injection de
`req`, `res`, utilisateur et contexte d'identité ; il sait renouveler la session
et distinguer un bearer fédéré courant
(`L:api/server/services/OpenIDSessionRefresh.js:12`,
`L:packages/api/src/auth/openid/session.ts:2131`). Il ne faut pas utiliser le JWT
de session LibreChat comme si c'était le jeton d'accès de Keycloak.

Réutilisation proposée : primitives d'identité, expiration, stockage de cache,
fournisseur OpenID et erreurs typées. Ajouter la logique RFC 8693 en TypeScript
dans `packages/api`, avec dépendances injectées et wiring CJS minimal. Ne pas
étendre le comportement métier du service JS legacy. Conserver le profil Entra
actuel par défaut pour MCP et ajouter un profil explicitement sélectionné.

Le cache RFC 8693 devra également distinguer issuer, tenant, utilisateur,
client délégant, audience, scopes, profil et version de configuration, plus le
hash de l'assertion. Ne pas réutiliser une clé MCP qui omet audience et profil.
Si l'expiration n'est pas exploitable, ne pas inventer une durée de cache.

`sub` et `act` sont des claims émis par Keycloak selon sa configuration et sa
version ; LibreChat ne doit pas les fabriquer. Il faudra vérifier en réel que
le profil de délégation retenu les produit, avec les audiences et scopes exigés.

### 2.3 Placeholders et barrières contre l'exfiltration

Le point d'entrée principal est `processMCPEnv`
(`L:packages/api/src/utils/env.ts:467`).

- Les champs utilisateur sont limités à une allowlist ; mots de passe et secrets
  ne sont pas des champs résolubles (`L:packages/api/src/utils/env.ts:39`,
  `L:packages/api/src/utils/env.ts:115`).
- La résolution admin des `${VAR}` précède l'insertion des valeurs utilisateur,
  pour éviter l'expansion de variables d'environnement injectées indirectement
  (`L:packages/api/src/utils/env.ts:395`).
- Une source DB/utilisateur est déduite du flag, de `dbId` ou de `source: 'user'`.
  Elle n'obtient que ses variables utilisateur déclarées, pas l'environnement
  système ni les champs utilisateur/OpenID/body
  (`L:packages/api/src/utils/env.ts:497`, `L:packages/api/src/utils/env.ts:416`).
- Les configurations de plugins sont clonées sans résolution de placeholders
  (`L:packages/api/src/utils/env.ts:484`).
- La persistance MCP retire les patterns `${...}`, `LIBRECHAT_OPENID_*`,
  `LIBRECHAT_USER_*`, `LIBRECHAT_GRAPH_*`, `LIBRECHAT_BODY_*` des cartes
  `headers` et `requestHeaders`
  (`L:packages/api/src/mcp/registry/db/ServerConfigsDB.ts:31`,
  `L:packages/api/src/mcp/registry/db/ServerConfigsDB.ts:73`).

Les données OpenID proviennent de `federatedTokens`/`openidTokens` ; les claims
d'ID token décodés sont des données de profil, pas une nouvelle vérification
d'authentification (`L:packages/api/src/utils/oidc.ts:275`). Les credentials
expirés peuvent imposer une reconnexion, et l'ID token a son propre contrôle
d'expiration (`L:packages/api/src/utils/env.ts:423`,
`L:packages/api/src/utils/oidc.ts:354`). La récupération directe du bearer est
limitée aux sources YAML/config fiables et cède devant OAuth/OBO/API key
(`L:packages/api/src/mcp/openid.ts:99`).

Pour OBO, les configurations utilisateur sont en plus soumises au droit
`MCP_SERVERS.CONFIGURE_OBO` de leur auteur, revérifié à l'exécution ; les sources
admin sont fiables (`L:api/server/services/OboPolicyService.js:17`).

Ces barrières répondent au scénario d'exfiltration décrit dans la mission pour
CVE-2026-31951. La présence des gardes et de leurs tests est constatée ; cette
reconnaissance ne constitue pas une certification exhaustive de correction de
la CVE. La suite de persistance couvre explicitement la suppression des
placeholders de credentials
(`L:packages/api/src/mcp/registry/__tests__/ServerConfigsDB.test.ts:1283`).

Pour AG-UI : aucun endpoint créé via une requête utilisateur, aucune provenance
utilisateur acceptée, aucun placeholder utilisateur dans l'URL. Résoudre les
secrets admin uniquement côté serveur, sans appliquer `processMCPEnv` à la
destination. Refuser les templates non résolus au lieu de les envoyer tels quels.

### 2.4 Construction et visibilité de la liste d'endpoints

`GET /api/endpoints` exige l'authentification et le middleware de configuration
(`L:api/server/routes/endpoints.js:10`). Le contrôleur appelle le service avec
la requête (`L:api/server/controllers/EndpointController.js:3`).

`createEndpointsConfigService` réutilise `req.config` ou charge une configuration
pour l'utilisateur, fusionne endpoints natifs/custom puis les ordonne
(`L:packages/api/src/endpoints/config/endpoints.ts:58`,
`L:packages/api/src/endpoints/config/endpoints.ts:220`). Les paramètres de
résolution incluent userId, rôle et tenant
(`L:packages/api/src/app/service.ts:584`) ; le cache de configuration les
différencie (`L:packages/api/src/app/service.ts:1083`).

La liste n'est donc pas nécessairement globale. Le frontend consomme cette
réponse, y associe les modèles et applique ses règles de présentation
(`L:client/src/components/Chat/Menus/Endpoints/ModelSelectorContext.tsx:63`,
`L:client/src/hooks/Endpoint/useEndpoints.ts:86`). Les endpoints agents ont des
règles spécifiques de permission et de catalogue que notre endpoint autonome
ne doit pas hériter artificiellement.

Le chemin custom fournit déjà une base de comparaison : la découverte résout
les en-têtes avec l'identité de l'utilisateur avant d'interroger `/models`
(`L:packages/api/src/endpoints/models.ts:282`,
`L:packages/api/src/endpoints/models.ts:310`,
`L:packages/api/src/endpoints/models.ts:326`). Le cache global est désactivé
quand les en-têtes sont liés à l'utilisateur, afin de ne pas partager sa liste
avec d'autres (`L:packages/api/src/endpoints/models.ts:228`).

Il faut cependant distinguer cette analogie du comportement exact : le frontend
ne supprime explicitement un endpoint vide que pour le type natif `agents`
(`L:client/src/hooks/Endpoint/useEndpoints.ts:145`,
`L:client/src/hooks/Endpoint/useEndpoints.ts:159`). Le wrapper OpenAI peut aussi
retourner une liste configurée lorsque la découverte est vide
(`L:packages/api/src/endpoints/models.ts:429`). Ce repli ne convient pas à une
découverte AG-UI utilisée pour filtrer les droits.

Point proposé dès la première version : filtrer les projections AG-UI côté serveur au
moment de la construction de `/api/endpoints`, avant l'ordre final, avec un cache
de découverte indépendant. Retirer chaque agent non autorisé, puis retirer
l'endpoint si aucun agent accessible ne reste. Garder cohérents catalogues,
modelSpecs et sélection restaurée ; ne pas modifier un objet de configuration
partagé en place. Le frontend ne doit pas afficher temporairement le catalogue
complet pendant la sonde, ni rétablir une sélection devenue non autorisée.

La configuration actuelle peut recevoir des couches utilisateur/rôle/tenant.
Pour garantir « YAML admin-only », le futur bloc AG-UI devra rester hors des
overrides utilisateur et des API d'écriture de configuration, et être résolu
depuis sa provenance de déploiement vérifiée. Le simple ajout d'un champ au
schéma global ne suffit pas à établir cette garantie.

### 2.5 Approbation native, checkpoint et reprise

Le runtime natif attache les hooks de politique, `humanInTheLoop` et un
checkpointer durable lorsqu'il supporte la pause/reprise
(`L:packages/api/src/agents/hitl/runtime.ts:28`). `AgentClient.handleRunInterrupt`
lit l'interruption SDK, capture le contexte et construit l'action
(`L:api/server/controllers/agents/client.js:4357`,
`L:api/server/controllers/agents/client.js:4477`).

Le gestionnaire conserve l'action et la génération ; `ApprovalLifecycle.pause`
installe la transition et une éventuelle barrière de persistance
(`L:packages/api/src/stream/ApprovalLifecycle.ts:110`). Le contrôleur persiste la
réponse inachevée avant de l'exposer
(`L:api/server/controllers/agents/request.js:2777`,
`L:api/server/controllers/agents/request.js:2945`).

Le traitement frontend tague les appels concernés avec les arguments et
décisions autorisées (`L:packages/chat/src/core/pending.ts:58`). La carte
`ToolApproval` affiche ces décisions et les recueille en lot
(`L:client/src/components/Chat/Messages/Content/ToolApproval.tsx:96`). Le contexte
d'approbation fournit l'adaptateur de soumission
(`L:client/src/components/Chat/Messages/Content/ApprovalContext.tsx:26`).

Actuellement, la mutation POSTe **toujours** sur `/api/agents/chat/resume`
(`L:client/src/data-provider/SSE/mutations.ts:92`). Une petite extension de ce
transport sera nécessaire pour router une reprise AG-UI sans `agent_id`.

Le contrôleur natif vérifie propriétaire, tenant, génération, endpoint, agent,
action et expiration (`L:api/server/controllers/agents/resume.js:780`). La
validation exige une décision autorisée et complète pour chaque outil, y compris
un objet JSON pour l'édition
(`L:packages/api/src/agents/hitl/resume.ts:356`). Il revendique ensuite la reprise
par transition atomique : un seul appel gagne et doit exécuter le run
(`L:api/server/controllers/agents/resume.js:1557`,
`L:packages/api/src/stream/ApprovalLifecycle.ts:387`).

La reprise native reconstruit le graphe depuis son checkpoint et appelle
`AgentClient.resumeCompletion`
(`L:api/server/controllers/agents/client.js:5450`). Cette partie ne doit pas être
utilisée comme si un agent distant possédait un checkpoint LangGraph local.
Notre AG-UI aura une continuation distante persistée, liée à son endpoint, au
thread et au message, avec les mêmes contrôles d'appartenance, d'expiration et
de concurrence, sans dépendance à un agent LibreChat.

Le rendu MCP-UI de notre base est déjà limité aux ressources HTML acceptées par
le renderer (`L:client/src/components/MCPUIResource/Renderer.tsx:32`). Sa
réutilisation devra préserver cette sandbox et ses restrictions de contenu.

## 3. Plan proposé après validation

1. **Conception** : rédiger `docs/agui/01-design.md`, fixer l'identité stable d'un
   endpoint, sa projection dans le sélecteur et le contrat AG-UI/HITL accepté.
   Établir explicitement les modes non supportés en v1, notamment les fonctions
   natives liées aux graphes et aux agents.
2. **Configuration** : ajouter le type `agui` et un bloc strict YAML, sans modèles
   LLM ni agent artificiel requis ; valider la provenance admin et interdire les
   overrides utilisateur. Ne jamais exposer URL interne ou credentials dans la
   projection publique si le client n'en a pas besoin.
3. **Authentification** : implémenter les trois modes exclusifs `user_token`,
   `api_key`, `obo`. Réutiliser le fournisseur OpenID et les primitives de cache.
   Ajouter RFC 8693 à côté de l'existant, avec audience/scopes explicites,
   expiration exploitable et aucun repli automatique après échec.
4. **Visibilité et découverte** : pour `user_token` et `obo`, sonde authentifiée
   par utilisateur, filtrage serveur et cache isolé par identité/configuration,
   échec fermé et aucune liste statique de repli. Pour `api_key`, agent partagé
   visible par défaut, avec restriction locale admin facultative. Supprimer
   l'endpoint vide et garder cohérents tous les catalogues du client.
5. **Transport et mapping** : nouveaux modules TypeScript avec dépendances
   injectées ; SSE borné, arrêt, nettoyage, état terminal cohérent et persistance
   des parties. Réutiliser les enveloppes de streaming. Protéger le DNS à la
   connexion et refuser les redirections ; permettre seulement les destinations
   internes explicitement autorisées par l'admin.
6. **HITL indispensable** : continuation distante durable, action complète,
   barrière de persistance et reprise atomique ; nouvelle requête vers l'agent
   avec auth recalculée. Réutiliser la carte existante et adapter uniquement son
   transport de reprise, sans faire dépendre AG-UI des routes d'accès aux agents.
7. **Ressources UI** : accepter seulement une convention versionnée et validée,
   réutiliser le rendu MCP-UI supporté ; documenter la limite des callbacks.
8. **Vérification** : flux SSE simulés pour succès/erreur/interruption/reprise,
   les trois modes d'auth et leurs échecs, refus d'une config utilisateur,
   placeholders dans l'URL, SSRF, absence de secrets dans erreurs/logs,
   doublons/reprises concurrentes, expiration et restauration après reload.
   Deux utilisateurs avec des droits différents, isolation du cache, absence
   d'endpoint sans accès, erreurs de découverte, révocation et tentative de run
   ou reprise directe sur un agent interdit ; absence d'affichage transitoire
   d'agents non autorisés et nettoyage des sélections/caches à la déconnexion.
   Tests de composants, typechecks et contrôles du dépôt selon les fichiers
   touchés. Essai réel MAF/Keycloak si ces services sont disponibles.

Les points de contact existants probables sont le schéma partagé des endpoints,
leur projection serveur, le sélecteur/catalogue, la soumission de conversation et
le transport de reprise. La logique métier nouvelle restera dans `packages/api` ;
`api` conservera principalement les routes et l'injection des dépendances.

Après validation, les commits seront séparés par préoccupation : config, auth,
visibilité, mapping, HITL, tests et docs, en anglais avec un préfixe conventionnel. Les commits
inspirés de la référence conserveront une attribution explicite, par exemple un
trailer `Inspired-by: https://github.com/SirCypkowskyy/LibreChat` et le SHA examiné.
La compatibilité de licence devra être respectée si du code devait être repris.
Aucun push ne sera effectué sans accord.

## 4. Visibilité par utilisateur : exigence de la première version

Le demandeur a explicitement avancé cette fonctionnalité au périmètre initial.
Cette section définit un contrat candidat, **pas une fonctionnalité déjà
implémentée**. L'affichage dépendra du mode d'authentification : autorisation
distante par utilisateur pour `user_token`/`obo` ; accès partagé par défaut pour
`api_key`, éventuellement restreint par une politique locale admin. Aucun flag
ne permettra de contourner les restrictions applicables.

### Contrat de découverte proposé

Chaque agent en mode `user_token` ou `obo` disposerait d'une URL de découverte dédiée,
protégée par les mêmes règles SSRF que son URL de run. Une sonde authentifiée,
sans transcript ni données de conversation, demanderait l'autorisation pour
l'agent configuré. Réponse `200` JSON `{ "authorized": true }` ou
`{ "authorized": false }` ; `401`/`403` signifient non autorisé. Le résultat
s'applique seulement à l'identité authentifiée et à cet agent ; la découverte
ne peut pas ajouter de destinations ou d'agents à la configuration admin.

Timeout, erreur, réponse invalide, identité absente ou échange OBO impossible :
agent non affiché, diagnostic sûr. Un refus explicite reste distinct d'une
indisponibilité pour les diagnostics et la possibilité de réessayer. Aucun
échec ne devient une autorisation, et aucune liste statique configurée ne sert
de repli. Les autres agents dont la sonde réussit restent accessibles.

### Identité et modes d'authentification

Pour `obo`, obtenir un jeton Keycloak pour l'audience cible avec les scopes de
découverte explicitement autorisés. Pour `user_token`, la sonde peut utiliser le
jeton d'accès utilisateur si l'agent accepte son audience et ses scopes.

En mode **`api_key`**, la clé authentifie LibreChat auprès d'un agent partagé.
L'agent sera visible par tous les utilisateurs authentifiés par défaut, sans
jeton utilisateur supplémentaire ni sonde distante d'autorisation individuelle.
Ce comportement est explicitement accepté par le demandeur. Une panne de l'agent
relève de sa disponibilité et ne crée pas un refus individuel de visibilité.

Proposition de restriction locale facultative, dans le YAML admin uniquement :
une liste de rôles LibreChat autorisés. Sans restriction, accès partagé ; avec
restriction, filtrage serveur à partir de l'identité et du rôle authentifiés,
jamais depuis une valeur fournie par le navigateur. Le contrat exact et la
réutilisation des permissions existantes seront fixés dans la conception.
Cette règle devra également être appliquée aux runs et reprises directs :
masquer un agent dans le sélecteur ne suffit pas à restreindre son utilisation.

### Cache, filtrage et révocation

Pour la découverte `user_token`/`obo`, cache indépendant, par
utilisateur/tenant/issuer/agent/endpoint/audience/scopes,
empreinte de configuration et contexte d'authentification. Proposition de TTL
configurables : autorisation 60 secondes maximum, refus 15 secondes maximum,
toujours bornés par l'expiration du jeton. Ne pas stocker les pannes transitoires
comme des refus durables ; invalider sur changement d'identité/configuration.
Regrouper les sondes simultanées seulement à identité identique et borner leur
nombre/délai. Ne jamais utiliser une autorisation expirée après un échec de sonde.
Pour `api_key`, évaluer la politique locale avec l'identité authentifiée ; aucun
cache de sonde individuelle n'est nécessaire. Toute projection mise en cache
doit tenir compte du tenant, du rôle et de la version de configuration.

Le filtrage précédera la réponse de `/api/endpoints` et toute projection publique
du catalogue. Seuls les agents autorisés seront renvoyés ; un endpoint sans
agent accessible sera omis. La liste de modèles, les modelSpecs, les sélections
restaurées et les caches navigateur devront suivre ce résultat sans mélanger
les utilisateurs, notamment après déconnexion/reconnexion. Une ancienne
conversation ne devra pas rendre sélectionnable un agent devenu interdit.

Une révocation peut rester visible jusqu'au prochain rafraîchissement dans la
limite du TTL ; un refus de run/reprise doit invalider l'autorisation en cache
et déclencher le rafraîchissement du catalogue. **Masquer une entrée est une
aide d'interface. L'agent distant doit contrôler l'accès à chaque run et à chaque
reprise**, même si une sonde récente a réussi : identité utilisateur pour
`user_token`/`obo`, clé de service pour `api_key`. Les routes LibreChat doivent
également vérifier l'identité, l'appartenance et la configuration autorisée,
y compris la restriction locale éventuelle et les requêtes directes qui
contournent le sélecteur.

## 5. Décisions et points non résolus

- Fixer la version du protocole/SDK et une fixture réelle MAF Python/.NET.
  Le framework cible est désormais fixé à `agent-framework 1.27.0` ; capturer
  une fixture réelle et identifier sa version de SDK AG-UI. Vérifier le casing
  du `RunAgentInput` et la représentation de l'interruption :
  `outcome.interrupts` et `resume[]` de pydantic-ai ne prouvent pas une
  interopérabilité avec tous les frameworks mentionnés.
- La gestion des interruptions, la conservation de l'état et la reprise côté
  agent MAF sont confirmées par le demandeur. Vérifier en réel l'édition/le rejet
  et le cycle complet avec `approval_mode="always_require"`, en contrôlant que
  l'outil ne s'exécute pas avant l'accord.
- La version minimale de Keycloak est fixée à `26.5.6`. Définir et vérifier le
  profil de token exchange sur cette base : client authentifié, audiences,
  scopes et claims `sub`/`act` réellement émis.
- Valider le contrat HTTP de découverte pour `user_token`/`obo` et la restriction
  locale admin facultative pour `api_key` (proposition : rôles LibreChat).
  Le partage par défaut en mode `api_key` est confirmé ; aucun mécanisme
  d'identité utilisateur distante supplémentaire n'est requis pour ce mode.
- Définir l'identifiant immuable des endpoints, leur renommage et le comportement
  si configuration/auth changent pendant une pause. Refuser une reprise ambiguë
  ou vers une autre destination.
- Choisir la persistance partagée de la continuation et sa rétention ; conserver
  l'état distant sur l'agent jusqu'à l'expiration correspondante. Ne pas promettre
  une reprise après redémarrage avec une simple map en mémoire.
- Définir l'idempotence côté agent : une reprise atomique locale ne supprime pas
  l'ambiguïté d'une requête distante acceptée dont la réponse réseau a été perdue.
- Fixer le périmètre `ui://` : nom CUSTOM versionné, MIME, liaison à l'outil et
  limites de taille. Ne pas confondre rendu HTML et callback distant typé.
- Les agents MAF et un Keycloak local n'ont pas été lancés à cette étape. Les
  tests existants ont été lus, pas exécutés. L'intégration réelle reste à valider.

**Arrêt ici, conformément à la mission : validation de cette reconnaissance et
du plan requise avant toute conception détaillée ou implémentation.**
