# Search Bot : identité visuelle et image ACR

Cette variante reprend le logo licorne et les couleurs du site
[Search Bot for enterprise search](https://ygo74.github.io/searchbot/) :
fond blanc, barre latérale `#f5f6fa`, liens `#7253ed` et boutons `#5739ce`.
Le mode sombre utilise une déclinaison de ces couleurs ; les modes de contraste élevé
de LibreChat restent prioritaires. La police est celle du système, comme sur le site.

La cible `searchbot` de `Dockerfile.ubi9` compile les icônes, le titre HTML et le
manifeste PWA avant de calculer les empreintes du cache hors ligne. Elle embarque
`config.yaml` sous `/app/librechat.yaml`, avec `APP_TITLE=Search Bot`.
La construction UBI 9 est la variante par défaut du script ACR, du workflow et de
Compose. Le fichier `Dockerfile.multi` conserve les anciennes cibles Alpine.

## Proposition de thème vert

`theme.yaml` propose une variante `searchbot-forest`, inspirée des couleurs du
[site de référence](https://www.ubp.com/fr), sans reprendre son nom, ses logos,
ses images ou ses fichiers de police. Ce fichier est un fragment de configuration,
pas un remplacement complet de votre configuration LibreChat. La palette violette
de `config.yaml` reste le défaut de l'image.

### Montrer les deux variantes avec la même image

| Variante | Fragment à utiliser pour `interface.theme` | Nom du thème | Fond latéral clair |
| --- | --- | --- | --- |
| Fond clair et accents verts | `theme-standard.yaml` | `searchbot` | `#F5F6FA` |
| Variante verte | `theme.yaml` | `searchbot-forest` | `#00635B` |

Copier uniquement le bloc `interface.theme` du fragment choisi dans votre fichier
externe monté sous `/app/librechat.yaml`, puis redémarrer `LibreChat-API` et recharger
la page. La même image convient aux deux présentations et conserve les mêmes logos.
Pour présenter les deux en parallèle, utiliser deux déploiements avec le même tag
d'image et un fichier YAML différent pour chacun.

`theme-standard.yaml` définit explicitement les sélections vert clair des menus,
le fond teinté des messages utilisateur et le bouton d'envoi vert. Le panneau
latéral reste clair ; les règles CSS de la variante `searchbot-forest` ne s'activent
pas. La palette violette historique reste disponible dans `config.yaml`.

Les noms `searchbot` et `searchbot-forest` ne sont pas des thèmes intégrés à LibreChat :
ils identifient les définitions complètes de ces fichiers. `theme: searchbot` seul
ne charge aucune palette. Pour vérifier le thème effectivement servi, consulter
`interface.theme` dans la réponse de `/api/config`, puis l'attribut `data-theme` de
la racine HTML dans les outils du navigateur. Il doit correspondre au nom du fragment
choisi après le redémarrage de l'API et le rechargement de la page.

Le fond du panneau est défini par `rgb-surface-sidebar` dans chaque mode du YAML.
Les règles de texte blanc, de champs lisibles et de boutons jaunes de `sidebar.css`
ne s'activent que pour `name: searchbot-forest`. Il faut remplacer le bloc complet,
car changer uniquement le nom ne remplace pas les couleurs. Retirer `interface.theme`
revient au thème natif LibreChat ; c'est différent de la première palette Search Bot.
L'image doit contenir la dernière feuille CSS pour afficher toutes les corrections
de la variante verte ; une fois cette image construite, la bascule ne nécessite
aucune nouvelle construction.

| Rôle | Clair | Sombre |
| --- | --- | --- |
| Liens et accent | `#00635B` | `#70D1C1` |
| Boutons à texte blanc | `#00635B` | `#00635B` |
| Survol des boutons | `#004D47` | `#006E64` |
| Conversation | `#FFFFFF` | `#18201F` |
| Barre latérale et historique | `#00635B` | `#00635B` |
| Sélection de navigation dans la barre latérale | `#004D47` | `#006E64` |
| Sélection des onglets | `#F5F0C7` | `#44401E` |

Pour l'activer, remplacer uniquement `interface.theme` dans le fichier externe
monté sous `/app/librechat.yaml` par celui de `theme.yaml`. Ne pas ajouter un second
bloc `interface`, et conserver vos endpoints, paramètres de sécurité et
`interface.customWelcome`. Redémarrer ensuite `LibreChat-API`, puis recharger
la page. L'image doit d'abord avoir été reconstruite avec `sidebar.css` pour que
les textes soient lisibles sur le nouveau fond vert. Une fois cette image déployée,
les changements de couleurs dans le YAML ne nécessitent plus de rebuild.
Les modes de contraste élevé restent prioritaires ; la variante ne change pas
les icônes ou le manifeste PWA.

`sidebar.css` limite les textes et icônes clairs, les survols verts et le champ de
recherche au thème `searchbot-forest`, dans le rail et les panneaux de la barre
latérale sur ordinateur et mobile. Le texte du chat et les menus rendus hors de
ces conteneurs conservent leurs couleurs. Cette portée locale est nécessaire car
le contrat de thème ne propose pas de couleur de texte propre à la barre latérale.
La feuille réutilise les variables sémantiques du thème plutôt que des couleurs
codées en dur et n'est importée que pendant la préparation de l'image Searchbot.
Les champs clairs, sélecteurs de modèle et de catégorie, boutons segmentés et fonds
d'icônes MCP utilisent le vert du thème pour leur texte, leurs indications de saisie
et leurs icônes. Les champs transparents et les libellés sur le panneau vert restent
blancs. En mode sombre, les surfaces et le vert suivent la palette sombre.
Cette correction nécessite elle aussi de reconstruire l'image Searchbot.

Sur le panneau vert, les boutons d'action principaux (dont « Enregistrer comme
pré-réglage ») ont un fond jaune `#C4B200`, un survol `#B0A000` et un état pressé
`#A69700`. Leur texte vert foncé `#00332F` reste lisible dans les trois états ;
la bordure jaune conserve la délimitation au survol. Les actions secondaires comme
« Réinitialiser » gardent leur contour. Ces couleurs sont définies par les variables
`--searchbot-action-*` de `sidebar.css` et s'appliquent aux deux modes du thème vert.
Les boutons du chat et des autres thèmes gardent leurs couleurs.

## Logo dans la navigation

La préparation de l'image Searchbot ajoute le logo actuel `assets/logo.svg` en haut
du rail de navigation sur ordinateur, en mode compact comme avec les libellés.
L'image conserve une taille fixe, n'ajoute aucune commande et reste décorative
pour les lecteurs d'écran. Le menu mobile est inchangé. Les sources du client
LibreChat et la cible de construction par défaut restent inchangées.

Ce changement est compilé : construire et publier une nouvelle image Searchbot,
puis utiliser son tag et recréer le conteneur API. Un simple redémarrage de l'ancienne
image ne peut pas ajouter le logo au rail.

Tests ciblés depuis la racine, avec Node 22.23 ou plus récent et les dépendances installées :

```bash
node --experimental-strip-types --test branding/searchbot/prepare.spec.mjs branding/searchbot/theme.spec.mjs
```

Les tests contrôlent la préparation du logo, les tokens du thème et un contraste
minimal de `4.5:1` pour les textes et boutons vérifiés dans les deux modes.
Ils ne remplacent pas une vérification visuelle de l'application compilée.

## Image Red Hat UBI 9 minimale

`Dockerfile.ubi9` part uniquement de `registry.access.redhat.com/ubi9/ubi-minimal:9.7`.
Les RPM sont installés avec `microdnf`, en activant le module Red Hat `nodejs:24`.
Aucun dépôt Alpine, Debian, EPEL ou NodeSource n'est ajouté. La compilation et
l'installation des dépendances de production se font dans des étapes séparées.
L'image finale contient le client compilé, les dépendances des seuls workspaces
backend, Node.js, npm/npx et Python, ainsi que `uv`/`uvx` pour les serveurs MCP.
Les compilateurs et pip ne sont pas copiés dans l'image finale.

Les installations désactivent les dépendances RPM faibles et les documents, nettoient
DNF dans la même couche et suppriment les caches npm et pip. L'application s'exécute
avec l'utilisateur `1001`, avec des dossiers de données compatibles avec le groupe
racine et les identifiants arbitraires d'OpenShift.

`LIBRECHAT_LOG_DIR=/app/logs` aligne les logs de l'API sur le dossier préparé dans
l'image et le volume Compose. Pour une image construite avant cette correction,
ajouter cette variable dans `services.api.environment` puis recréer le conteneur.
Le dossier hôte `logs` doit être accessible en écriture à l'utilisateur configuré
dans Compose ; sous WSL, privilégier un dossier dans le système de fichiers Linux.

Prévoir au moins 10 Go libres pour les étapes de compilation et les couches
intermédiaires, dans le stockage Podman et son dossier temporaire. Leur taille est
supérieure à celle de l'image finale. `TMPDIR` peut déplacer les fichiers temporaires
vers un volume disposant de plus d'espace.

Construction locale, avec une seule architecture et une compilation à la fois :

```bash
podman build --file Dockerfile.ubi9 --target searchbot --platform linux/amd64 --jobs 1 --tag localhost/searchbot/librechat:ubi9 .
```

Validation locale effectuée avec Podman : construction complète réussie, image
`linux/amd64` de 1,27 Go non compressés. Les contrôles dans le conteneur vérifient
UBI 9, Node.js 24, l'utilisateur `1001`, les imports des modules backend, la
configuration Searchbot, le module natif Sharp, le client compilé et l'écriture
dans les dossiers de données. Les compilateurs, pip et les caches de téléchargement
sont absents de l'image finale. Cette vérification utilise les dépôts UBI publics ;
elle ne couvre pas un déploiement complet avec MongoDB ni l'accès à Satellite.

### Construction via Red Hat Satellite

Remplacer `UBI_IMAGE` par la référence UBI 9 importée dans votre registre d'entreprise.
Le secret `satellite-repos` contient un fichier `.repo` configuré avec vos URL Satellite,
les clés de signature RPM et, si nécessaire, les chemins de certificats ci-dessous.
Lorsque ce secret est fourni, seuls les dépôts de ce fichier sont utilisés par DNF :
les dépôts publics de l'image sont exclus de cette construction.

```bash
podman build --file Dockerfile.ubi9 --target searchbot --platform linux/amd64 --jobs 1 \
  --build-arg UBI_IMAGE=registre.entreprise/ubi9/ubi-minimal:9.7 \
  --secret id=satellite-repos,src=/chemin/satellite.repo \
  --secret id=satellite-ca,src=/chemin/satellite-ca.pem \
  --secret id=satellite-cert,src=/chemin/client.pem \
  --secret id=satellite-key,src=/chemin/client.key \
  --tag localhost/searchbot/librechat:ubi9 .
```

Dans le `.repo`, utiliser `sslcacert=/run/secrets/satellite-ca.pem`, et si votre
Satellite demande une authentification client, `sslclientcert=/run/secrets/satellite-cert.pem`
et `sslclientkey=/run/secrets/satellite-key.pem`. Conserver la validation TLS et RPM.
Omettre les secrets de certificats inutiles. Les dépôts doivent fournir le module
Node.js 24, npm, Python 3, pip et les outils GCC/make. Les secrets sont montés pendant
les installations et ne sont pas embarqués dans l'image.

Satellite fournit les RPM ; LibreChat a également besoin des dépendances npm et du
paquet Python `uv`. Pour vos miroirs internes, ajouter `--secret id=npmrc,src=/chemin/npmrc`
et `--secret id=pip-config,src=/chemin/pip.conf`. La configuration pip utilise
`index-url` et la configuration npm `registry` (avec les authentifiants nécessaires).
Certaines dépendances du lockfile pointent directement vers des archives externes :
elles doivent aussi être accessibles ou répliquées selon votre politique réseau.
La vérification locale des dépôts UBI publics ne valide pas l'accès à votre Satellite.

## Conditions d'utilisation après connexion

La redirection OpenID reste directe vers Keycloak, y compris après expiration du
token. Les conditions sont demandées après authentification, une seule fois par
compte et par version. Dans votre configuration externe, conserver vos autres
paramètres `interface` et ajouter :

```yaml
interface:
  termsOfService:
    modalAcceptance: true
    version: "2026-12-12"
    modalTitle: "Conditions d'utilisation"
    modalContent: "Votre texte de conditions d'utilisation."
```

Lors d'une modification des conditions, changer aussi `version`, puis recharger
la configuration ou redémarrer l'API. Chaque utilisateur doit accepter cette
nouvelle version ; les connexions suivantes ne demandent plus d'acceptation.
Les dates restent stables tant que la version ne change pas. Sans `version`, les
acceptations historiques restent valables ; `config/reset-terms.js` reste utilisable
pour les réinitialiser explicitement. Ajouter une version pour la première fois
demande une nouvelle acceptation aux comptes existants.

Le serveur compare aussi la version pour les fonctionnalités protégées, dont les
tâches planifiées et l'enrôlement des serveurs de code. Un onglet qui affiche une
ancienne version ne peut pas enregistrer l'acceptation de la nouvelle : le client
recharge la configuration et l'état d'acceptation après ce refus.
La première installation de ce changement nécessite de reconstruire l'image ;
les modifications ultérieures du texte et de sa version dans un YAML monté ne
nécessitent pas de rebuild. Conserver `OPENID_AUTO_REDIRECT=true` pour la redirection
SSO automatique. L'image et l'archive précédemment validées ne contiennent pas encore
ce changement.

## Construction et publication depuis une machine locale

Prérequis : Podman (recommandé sur Fedora) ou Docker avec Buildx, et Azure CLI pour
publier. Le script détecte Podman en priorité ; `CONTAINER_ENGINE=podman` ou
`CONTAINER_ENGINE=docker` permet de choisir explicitement le moteur.
Utiliser Podman sans `sudo` pour garder les images et la connexion ACR dans votre compte.
Depuis la racine du dépôt :

```bash
# Construire l'image locale avec Podman ou Docker.
bash utils/docker/acr.sh build v1

# Se connecter à Azure, puis construire et publier.
az login
az account set --subscription <identifiant-abonnement>
bash utils/docker/acr.sh publish v1
```

Résultat : `aksbootstrap.azurecr.io/searchbot/librechat:v1`.
Sans argument de tag, le script utilise les 12 premiers caractères du commit courant.
Il construit le contenu du dossier local, y compris les modifications non commitées.
Utiliser un dossier propre pour qu'un tag de commit identifie exactement le contenu.
`ACR_NAME` et `ACR_REPOSITORY` permettent de changer le registre et le dépôt.
Le script construit une seule architecture : `linux/amd64`. Il utilise
`Dockerfile.ubi9` ; `CONTAINERFILE` permet de sélectionner un autre fichier.

Sans moteur de conteneurs local, ACR Tasks peut construire directement le dossier et publier :

```bash
az login
bash utils/docker/acr.sh remote v1
```

Avec Podman, le script récupère un jeton via `az acr login --expose-token` et le
transmet à `podman login` sur son entrée standard, puis utilise `podman build` et
`podman push`. Le jeton ne figure pas dans les arguments ni dans la sortie du script.
Pour se connecter au registre sans reconstruire :

```bash
bash utils/docker/acr.sh login
```

La publication locale nécessite un droit d'écriture sur le registre : `AcrPush`
pour un registre utilisant RBAC classique, ou `Container Registry Repository Writer`
avec les conditions adaptées pour un registre utilisant RBAC + ABAC. ACR Tasks
nécessite aussi les droits de lancement d'une construction et une configuration réseau
qui autorise l'accès aux sources et aux registres de base. La commande `remote` utilise
une seule plateforme.

## GitHub Actions avec Azure OIDC

Le workflow **Build Searchbot image for ACR** se lance manuellement sur la branche
contenant ces fichiers. Il construit sans publier par défaut. Cocher `publish` pour
publier ; un tag vide utilise le SHA complet du commit. Aucun tag `latest` n'est
ajouté automatiquement : indiquer explicitement `latest` si souhaité.

Configurer trois variables du dépôt GitHub dans **Settings → Secrets and variables
→ Actions → Variables** :

| Variable                | Valeur                                                    |
| ----------------------- | --------------------------------------------------------- |
| `AZURE_CLIENT_ID`       | Client ID de l'application ou de l'identité managée Azure |
| `AZURE_TENANT_ID`       | ID du tenant Azure                                        |
| `AZURE_SUBSCRIPTION_ID` | ID de l'abonnement contenant l'ACR                        |

Ajouter à cette identité une fédération OIDC GitHub :

- Émetteur : `https://token.actions.githubusercontent.com`
- Audience : `api://AzureADTokenExchange`
- Sujet pour cette branche : `repo:ygo74/custom-librechat:ref:refs/heads/feat/searchbot-branding-acr`

Après fusion, créer la fédération correspondant à la branche de lancement, par exemple
`repo:ygo74/custom-librechat:ref:refs/heads/main`. Donner à l'identité les droits de
publication indiqués ci-dessus sur `aksbootstrap`. L'authentification ne demande pas
de secret client ni d'activer le compte administrateur du registre. Le runner doit
pouvoir joindre ACR ; avec un registre accessible uniquement par réseau privé,
utiliser un runner connecté à ce réseau.

Le workflow doit être présent sur la branche par défaut pour apparaître dans la liste
Actions et être lancé via `workflow_dispatch`. Les fichiers de cette branche sont
préparés localement ; ils doivent être commités et poussés avant un lancement GitHub.

## Utilisation avec Podman Compose sur Fedora

Installer le fournisseur Compose si nécessaire :

```bash
sudo dnf install podman-compose
```

Préparer `.env` à partir de `.env.example` et renseigner les paramètres LibreChat.
Définir `UID` et `GID` dans ce fichier avec les valeurs affichées par `id -u` et
`id -g`. Créer les dossiers de données avec votre utilisateur :

```bash
mkdir -p images uploads logs data-node meili_data_v1.35.1
```

Le complément `docker-compose.searchbot.podman.yml` applique `keep-id` aux services
qui utilisent ces identifiants et `:Z` aux volumes locaux pour SELinux. Le monter
après les deux autres fichiers, en utilisant Podman sans `sudo` :

```bash
# Construire depuis les sources et démarrer.
SEARCHBOT_TAG=v1 podman compose -f docker-compose.yml -f docker-compose.searchbot.yml -f docker-compose.searchbot.podman.yml up -d --build

# Ou utiliser une image déjà publiée dans ACR.
bash utils/docker/acr.sh login
SEARCHBOT_TAG=v1 podman compose -f docker-compose.yml -f docker-compose.searchbot.yml -f docker-compose.searchbot.podman.yml up -d --no-build
```

## Utilisation avec Docker Compose

Préparer `.env` à partir de `.env.example` et renseigner les paramètres LibreChat
(clés des fournisseurs, secrets de session, ports et identifiants utilisateur).
Puis, depuis la racine du dépôt :

```bash
# Utiliser une image publiée avec le tag v1.
az acr login --name aksbootstrap
SEARCHBOT_TAG=v1 docker compose -f docker-compose.yml -f docker-compose.searchbot.yml up -d --no-build

# Ou construire directement depuis les sources.
SEARCHBOT_TAG=v1 docker compose -f docker-compose.yml -f docker-compose.searchbot.yml up -d --build
```

Le fichier complémentaire change le service `api`. MongoDB, le service RAG et les autres
services conservent la configuration Compose existante. Par défaut, il utilise `latest` ;
choisir le tag effectivement construit ou publié avec `SEARCHBOT_TAG`.

Pour personnaliser les endpoints ou les autres paramètres de LibreChat, partir de
`branding/searchbot/config.yaml`, puis monter votre configuration sous
`/app/librechat.yaml`. Conserver `interface.theme` et `interface.customWelcome` pour
garder le rebranding. Les identifiants restent dans les variables d'environnement
ou dans un gestionnaire de secrets, hors de l'image. Pour AKS, autoriser également
l'identité du kubelet à tirer les images (`AcrPull` en RBAC classique, ou le rôle
Repository Reader adapté en ABAC).

## Origine des fichiers visuels

`assets/searchbot-logo.png` provient de
`https://ygo74.github.io/searchbot/assets/images/Licorne2.png`.
Les favicons et icônes PWA sont des déclinaisons carrées de ce logo.
`logo.svg` embarque le PNG pour ne dépendre d'aucun appel au site Searchbot au démarrage.
Le script `prepare.mjs` s'exécute uniquement dans l'étape de compilation de l'image ;
il échoue explicitement si les textes attendus dans les sources amont ont changé.
