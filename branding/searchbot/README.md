# Search Bot : identité visuelle et image ACR

Cette variante reprend le logo licorne et les couleurs du site
[Search Bot for enterprise search](https://ygo74.github.io/searchbot/) :
fond blanc, barre latérale `#f5f6fa`, liens `#7253ed` et boutons `#5739ce`.
Le mode sombre utilise une déclinaison de ces couleurs ; les modes de contraste élevé
de LibreChat restent prioritaires. La police est celle du système, comme sur le site.

La cible `searchbot` de `Dockerfile.multi` compile les icônes, le titre HTML et le
manifeste PWA avant de calculer les empreintes du cache hors ligne. Elle embarque
`config.yaml` sous `/app/librechat.yaml`, avec `APP_TITLE=Search Bot`.
La cible par défaut `api-build` conserve l'image LibreChat d'origine.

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
`ACR_NAME`, `ACR_REPOSITORY` et `PLATFORM` permettent de changer le registre,
le dépôt et la plateforme (par défaut `linux/amd64`). Pour `build`, garder une seule
plateforme compatible avec le moteur local. Avec Podman, `build` et `publish`
utilisent une seule plateforme. Avec Docker Buildx, `publish` peut utiliser plusieurs
plateformes si le constructeur les prend en charge. Une autre architecture nécessite
un constructeur ou une émulation adaptés.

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
