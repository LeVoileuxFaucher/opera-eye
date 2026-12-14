# Opera Eye

Pont local entre Opera GX et l'agent. L'extension envoie l'onglet actif (URL, titre,
texte, DOM, liens, images, formulaires, sélection...) vers un petit serveur HTTP qui
n'écoute que sur `127.0.0.1:8787`. Toutes les routes de données exigent un jeton
aléatoire de 64 caractères.

Depuis la version 1.1, le pont peut aussi **remplir des formulaires**, uniquement
quand l'utilisateur clique sur **Compléter** dans le popup. Il ne navigue jamais,
ne clique jamais et ne soumet jamais un formulaire.

## Installation (une seule fois)

> Prérequis : Windows, PowerShell 5.1, Opera GX (ou Chrome/Edge, extension MV3).

1. Pont + jeton + démarrage automatique :

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
   ```

   Le script crée un jeton aléatoire par machine dans
   `%LOCALAPPDATA%\opera-eye\token.txt`, écrit `extension\config.js`
   (fichier ignoré par git) et crée `extension\gemini-config.js` à partir du
   modèle.

2. Dans Opera GX : `opera://extensions` → activer **Mode développeur** →
   **Charger l'extension non empaquetée** → choisir le dossier
   `opera-eye\extension` (le dossier `extension/` du dépôt).

3. Clé Gemini : coller la clé dans le popup, section **Gemini**. Elle reste
   dans le stockage de l'extension et n'est jamais écrite dans le dépôt.

4. Vérifier : ouvrir un onglet, cliquer sur l'icône **Opera Eye**, le voyant doit être vert.

### Depuis un clone

`extension/config.js` et `extension/gemini-config.js` ne sont pas versionnés.
Après un `git clone`, lancer `install.ps1` : il génère les deux fichiers et
démarre le pont. Sans lui, l'extension se charge mais le pont reste muet.


## Fonctionnement

- L'extension envoie un instantané quand : onglet activé, page chargée/modifiée,
  fenêtre focus, et toutes les minutes (alarme).
- Si le pont est coupé, le dernier instantané est mis en file et renvoyé au retour du pont.

### PDF et pages non injectables

Opera n'injecte pas de script dans son lecteur PDF. L'extension :

1. télécharge le PDF (avec les cookies de la session, donc les PDF authentifiés
   fonctionnent), l'enregistre dans `%LOCALAPPDATA%\opera-eye\latest.pdf` et
   renvoie son chemin (`pdfPath`) à l'agent ;
2. capture aussi la zone visible en PNG (`shotPath`), utile pour un canvas,
   une page interne ou un PDF impossible à télécharger.

Le texte du PDF est extrait localement par `pdftotext` (installé
automatiquement au premier usage, ~43 Mo), avec un repli Word explicite
(`-UseWord`). Aucun OCR : un PDF scanné sans couche texte ne donnera rien.

### Assistance de formulaire

Dans le popup : une consigne facultative, puis **Compléter** (et **Annuler**
pour revenir en arrière).

1. L'extension capture les champs modifiables du cadre principal **et des
   iframes de même origine** (H5P, questionnaires embarqués, etc.), avec des
   identifiants en mémoire (pas d'attributs ajoutés au DOM).
2. Remplissage **déterministe** avec `%LOCALAPPDATA%\opera-eye\profile.json` :
   nom, courriel, téléphone, adresse, date de naissance, province, sexe...
   La consigne peut trancher un choix simple (« disponible mardi » → « Oui »),
   et les champs libres utilisent les textes de `answers`.
3. Pour le reste, l'extension appelle **Gemini** directement (API native
   `generativelanguage.googleapis.com`, clé dans l'en-tête `x-goog-api-key`).
   Elle lui envoie : URL, titre, titres et texte de la page (30 000 car. pour le
   cadre principal + iframes de même origine), schéma des champs restants, profil
   (sans données de tiers), consigne, et si la case est cochée une capture JPEG
   de la zone visible. Le profil contient aussi les compétences, projets, prix,
   liens (GitHub, portfolio) et faits issus du CV, utilisés pour rédiger les
   champs libres. Gemini répond par un JSON d'actions limité à `setValue`,
   `setContentEditable`, `selectOption`, `setChecked`, `choose`.
4. L'extension valide type + cible (`gemini.js`), applique, surligne en vert et
   propose **Annuler**. L'utilisateur clique lui-même sur Continuer / Envoyer.

### Suivi et arrêt de la requête IA

Pendant **Compléter**, le popup affiche l'étape en cours (lecture de la page,
envoi au modèle, réponse reçue, nombre d'actions proposées, application) et un
chronomètre. Le bouton rouge **Arrêter** abandonne la requête immédiatement : le
popup se libère, rien de l'IA n'est appliqué, et le remplissage local déjà fait
est conservé (**Annuler** le retire). Il n'y a **aucune limite de temps** : Gemini peut prendre le temps qu'il faut (images,
pages longues). Un signal de vie toutes les 15 s garde le popup et l'extension actifs.
Seul **Arrêter** coupe la requête. Les erreurs réseau et les « serveur occupé » sont
affichés, avec un nouvel essai automatique.

### Formats de pages et de formulaires pris en charge

| Format | Comment c'est géré |
|---|---|
| Champs natifs : texte, courriel, tél, URL, textarea | Remplis, avec respect de `maxlength` |
| Dates et nombres : `date`, `datetime-local`, `time`, `month`, `number`, `range` | Valeurs converties au format exigé (`12/05/2000` → `2000-05-12`, `9h30` → `09:30`, `1 234,5` → `1234.5`) ; un format refusé par le champ est signalé |
| Listes `select`, y compris à choix multiple et très longues (300 options) | Libellé choisi par l'IA ; plusieurs valeurs pour `multiple` |
| Radios et cases, avec ou sans `<label>` (texte juste après la case) | Libellé lu aussi dans `aria-label`, dans le texte voisin ou dans l'en-tête de colonne |
| Matrices / échelles de Likert (tableaux de radios) | Une question par ligne, intitulé de colonne comme option, titre du tableau comme rubrique |
| Groupes de cases (`fieldset`, `role="group"`) | La légende est transmise comme rubrique |
| Texte à trous (champs sans étiquette dans une phrase) | La phrase est transmise avec `[___]` à l'emplacement du champ |
| Éditeurs riches (`contenteditable`, `plaintext-only`, TinyMCE/CKEditor en iframe, ProseMirror, Quill) | Saisie par commande d'édition comme au clavier, retours à la ligne conservés |
| ARIA : `role="radio"`, `checkbox`, `switch` (H5P, Google Forms...) | Détectés même sans classe particulière ; annulation fidèle |
| Listes à suggestions et autocomplétion (`role="combobox"`, react-select, adresses) | Le texte est saisi puis la suggestion correspondante est cliquée ; si aucune ne correspond, le texte reste |
| Composants web à Shadow DOM ouvert | Parcourus en profondeur |
| iframes de même origine, y compris imbriqués en `about:blank` / `srcdoc` / `blob:` (H5P de Moodle) | Lus et remplis |
| iframes d'un autre domaine (formulaire intégré d'un autre site) | **Uniquement si tu coches l'option** du popup ; le bandeau nomme le domaine |
| Formulaires qui s'affichent après coup (SPA, chargement asynchrone) | Attente jusqu'à 4 s |
| Champs qui apparaissent après un choix (pays → province, « Autre, précisez ») | Jusqu'à 3 tours ; seuls les nouveaux champs sont envoyés à l'IA |
| Grands formulaires | Jusqu'à 400 champs par page |

Ignorés volontairement : mots de passe, fichiers, couleurs, cartes, NAS, CAPTCHA, champs de
recherche, formulaires de connexion, champs désactivés ou en lecture seule. L'IA ne coche
jamais seule les consentements, conditions, attestations, signatures ni infolettres.

**Limites connues** : glisser-déposer, tri et appariement (H5P « Drag and Drop »), jeux et
`canvas` ; visionneuses PDF et Google Docs/Sheets ; Shadow DOM fermé ; listes personnalisées
sans champ de saisie (la sélection est tentée par clic mais n'est pas garantie) ; formulaires
en plusieurs étapes (l'extension ne clique jamais sur Suivant : clique-le, puis relance
**Compléter**). Ces formats ont été validés sur une page de test simulée, pas sur des sites réels.

### Configuration de Gemini

- Clé : section **Gemini** du popup (stockée dans l'extension), ou
  `extension/gemini-config.js` (valeur par défaut, jamais écrasée par `install.ps1`).
  Le popup prime sur le fichier. Le bouton **Tester** vérifie la clé et le modèle.
- Modèle : `gemini-flash-latest` par défaut (alias toujours à jour). Si un modèle
  est introuvable, l'extension essaie `gemini-3.8-flash` puis `gemini-3.5-flash-lite`.
- Liste des modèles : la liste déroulante **Modèle** propose tous les modèles de
  texte accessibles avec ta clé (`GET /v1beta/models`), filtrés pour ne garder que
  ceux qui savent remplir un formulaire (les modèles audio, image, embeddings, TTS,
  `live`, `transcribe`, `lyria`, etc. sont écartés). Les alias `-latest` passent en
  premier, puis les générations les plus récentes. L'ordre est ensuite ajusté par
  usage récent : le dernier modèle utilisé (Compléter, Tester ou Enregistrer)
  remonte en tête, marqué « · récent ». La liste est mise en cache 6 h et rechargée
  à l'ouverture du popup ; si l'API ne répond pas, trois modèles par défaut sont
  proposés.
- Les clés `AQ.…` créées dans AI Studio fonctionnent avec l'endpoint natif. Si le
  test renvoie `ACCESS_TOKEN_TYPE_UNSUPPORTED`, vérifie dans AI Studio que l'API
  Generative Language est activée pour le projet de la clé, ou crée une nouvelle clé.
- Le pont reste nécessaire uniquement pour `profile.json` et l'envoi d'instantanés ;
  sans lui, Gemini fonctionne mais ne reçoit pas ton profil.

Garde-fous : aucun type `click` / `navigate` / `submit` ; clics sur liens,
boutons et soumissions interceptés pendant l'application ; URL et empreinte du
formulaire vérifiées avant/après ; champs `password`, `file`, `hidden`,
`autocomplete^=cc-*`, CVV, NAS et CAPTCHA jamais capturés ; job unique avec
expiration à 120 s. Les iframes d'une autre origine ne sont pas lues. Les cadres `about:blank` / `srcdoc` imbriqués dans un cadre lu le sont (H5P de Moodle écrit son quiz dans un `about:blank` à l'intérieur de `embed.php`). Si rien n'est détecté, l'erreur liste les cadres lus et ignorés.

Les pages sans formulaire (article, cours, page de lecture) sont détectées
comme telles : champs de recherche, menus « aller à » et réglages
d'accessibilité sont ignorés, et le popup affiche
« aucun formulaire à remplir détecté sur cette page » au lieu de proposer un
élément à remplir.

Si l'IA est indisponible (quota Gemini atteint, réseau, clé refusée), le remplissage local
reste appliqué et le popup indique combien d'éléments restent à remplir à la
main. Aucune pause n'est imposée : tu peux relancer **Compléter** tout de suite,
ou cliquer **Arrêter** pendant la requête. Pour les textes libres, renseigne
`answers` dans `profile.json`
(`presentation`, `motivation`, `experience`, `availability`, `strengths`).

### Icône de la barre d'outils

| Icône | Signification |
|---|---|
| **Vert** | L'agent reçoit le contenu : HTML, texte de PDF, ou capture |
| **Gris** | Rien de lisible : pont coupé ou page protégée |

L'icône est régénérée par `make-icons.ps1` (dossier `extension/icons/`).

## Fichiers

| Chemin | Rôle |
|---|---|
| `extension/` | Extension MV3 à charger dans Opera GX |
| `extension/config.js` | Jeton + endpoint (généré par `install.ps1`, **ignoré par git**) |
| `extension/config.example.js` | Modèle de `config.js` |
| `extension/gemini.js` | Client Gemini : prompt, appel API, validation des actions |
| `extension/gemini-config.js` | Clé et modèle Gemini par défaut (**ignoré par git**) |
| `extension/gemini-config.example.js` | Modèle de `gemini-config.js` |
| `extension/assist.js` | Moteur de capture / remplissage / annulation, injecté à la demande |
| `extension/frames.js` | Fusion des iframes de même origine (H5P) en un seul formulaire |
| `test/h5p-like.html` + `test/h5p-embed.html` | Quiz H5P simulé (radios masquées + options ARIA) |
| `test/formats.test.js` + `formats.html` | Galerie de formats (jsdom) : `cd test && npm install && node formats.test.js` |
| `test/cancel.test.js` | Annulation, absence de délai et étapes (faux navigateur) : `node test/cancel.test.js` |
| `test/frames-select.test.js` | Vérifie la sélection des cadres (`node test/frames-select.test.js`) |
| `test/frames-test.html` | Vérifie la capture, le choix et l'annulation dans une iframe |
| `bridge.ps1` | Serveur local `HttpListener` |
| `start-bridge.vbs` | Lancement silencieux |
| `install.ps1` | Jeton, config, raccourci Startup, démarrage |
| `test/fixture.html` | Formulaire de test (bouton et lien piégés) |
| `.gitignore` | Exclut `config.js`, `gemini-config.js` et les dépendances |

Données (hors dépôt) : `%LOCALAPPDATA%\opera-eye\`
- `token.txt` : jeton (ACL limitée à l'utilisateur)
- `latest.json` : dernier instantané
- `profile.json` : profil de remplissage (identité, coordonnées, réponses types)
- `bridge.log` : journal (métadonnées uniquement, pas le contenu)

## API

Toutes les requêtes de données : en-tête `X-Token: <jeton>`.

```powershell
$t = (Get-Content "$env:LOCALAPPDATA\opera-eye\token.txt" -Raw).Trim()

Invoke-RestMethod http://127.0.0.1:8787/health                    # état, sans contenu
Invoke-RestMethod http://127.0.0.1:8787/page -Headers @{'X-Token'=$t}   # instantané complet
Invoke-RestMethod http://127.0.0.1:8787/page -Headers @{'X-Token'=$t} |
  Select-Object url, title, textLength, pdfPath, shotPath
```

Routes d'écriture (réservées à l'extension, jeton obligatoire) :
`POST /push` (JSON), `POST /pdf` (binaire, ≤ 64 Mo), `POST /shot` (PNG, ≤ 16 Mo),
`POST /profile` (JSON). Les routes `/assist` (ancien agent opencode) ne sont plus
utilisées : Gemini est appelé par l'extension.

Assistance :

```powershell
Invoke-RestMethod http://127.0.0.1:8787/profile -Headers @{'X-Token'=$t}
Invoke-RestMethod "http://127.0.0.1:8787/assist?id=<id>" -Headers @{'X-Token'=$t}
```

`POST /assist` attend `{ url, title, instruction, pageToken, schema, profile }`
et renvoie `{ ok, id }`. `GET /assist?id=` renvoie
`{ state: pending|done|error, actions[], notes, error }`.

Depuis l'agent :

```js
const t = (await tools.shell ...).token  // ou lecture du fichier
const r = await fetch('http://127.0.0.1:8787/page', { headers: { 'X-Token': t } });
```

## Test du remplissage

1. `opera://extensions` → **Actualiser** l'extension.
2. Ouvrir `test/fixture.html` dans Opera. Ce formulaire contient un bouton
   « Continuer » et un lien piégés : leurs champs déclenchent un clic pendant le
   remplissage, qui doit être bloqué.
3. Cliquer l'icône Opera Eye → **Compléter**. Vérifier que les valeurs
   apparaissent, que `NAS` et `Mot de passe` restent vides, et que l'URL ne
   change pas. **Annuler** doit tout remettre à zéro.

Test du client Gemini (faux `fetch`, sans réseau) : `node test/gemini.test.js`.

`test/assist.js` est une copie de `extension/assist.js` pour ce test local ;
ressynchroniser après modification.

## Sécurité

- Écoute exclusive sur `127.0.0.1` (aucun accès réseau).
- Jeton obligatoire sur `/page`, `/profile`, `/assist` et les routes d'écriture ;
  comparaison à longueur constante.
- `POST /push`, `/pdf`, `/shot`, `/profile` et `/assist` n'acceptent que les
  origines `chrome-extension://...`.
- Corps limité à 8 Mo, JSON validé, écriture atomique.
- Le dossier de données est restreint à `DOMAINE\Utilisateur`.
- Quand tu cliques **Compléter**, le contenu de la page, le schéma des champs et ton
  profil (hors `family`, `roommates`, `references`) sont envoyés à Google (Gemini).
  Ne l'utilise pas sur une page dont le contenu ne doit pas quitter ton poste.
- La clé Gemini est stockée en clair dans `chrome.storage.local` et/ou
  `gemini-config.js` : ne partage pas le dossier `extension/`, et révoque la clé
  dans AI Studio si elle a fuité.
- Le texte de la page est traité comme une donnée par le prompt (anti-injection),
  et chaque action est revalidée (type + cible) avant application.
- L'assistance ne peut produire que des actions de remplissage : aucun type
  `click`, `navigate` ou `submit` n'existe dans le contrat. Les clics sont
  interceptés pendant l'application et l'URL est vérifiée avant/après.
- L'extension ne lit ni les cookies ni le `localStorage`.
- Les données de tiers du profil (`family`, `roommates`, `references`) ne sont
  jamais envoyées au fournisseur du modèle : elles restent dans `profile.json`.
- Rotation du jeton : `bridge.ps1 -Rotate`, puis relancer `install.ps1` et
  recharger l'extension.

## Limites

- Impossible de lire `opera://`, `chrome://`, la page des extensions, les PDF et
  certains contenus protégés (DRM) : seuls URL et titre sont alors disponibles.
- Les pages très longues sont tronquées : texte 200 000 caractères, HTML 400 000.
- Le pont doit être relancé après une rotation de jeton (le raccourci Startup suffit
  au prochain démarrage).

---

## English

**Opera Eye** is a local bridge between Opera GX and an AI agent. The extension
pushes the active tab (URL, title, text, DOM, links, forms, selection) to a small
HTTP server that listens on `127.0.0.1` only. Every data route requires a random
64-character token.

On explicit click (**Compléter** / *Fill*) it can also fill forms with Gemini:
the profile and the page are sent to Google, the model answers with a strict JSON
list of fill actions, and the extension validates and applies them. There is no
`click`, `navigate` or `submit` action — you always submit the form yourself.

### Install

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
```

The script generates `extension/config.js` (machine-local token) and
`extension/gemini-config.js` from the example files. Both are git-ignored; never
commit them. Then load `extension/` as an unpacked extension
(`opera://extensions` → developer mode) and paste your Gemini API key in the
popup, **Gemini** section.

### What stays on your machine

- `%LOCALAPPDATA%\opera-eye\token.txt` — bridge token
- `%LOCALAPPDATA%\opera-eye\profile.json` — the filling profile
- `extension/config.js`, `extension/gemini-config.js` — ignored by git

### Tests

`node test/gemini.test.js`, `node test/cancel.test.js`,
`node test/frames-select.test.js`, and `cd test && npm install && node formats.test.js`.

MIT licence.
