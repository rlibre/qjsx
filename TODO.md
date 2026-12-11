# TODO

Ce qui est fait est décrit dans `doc/decisions.md` (indexé dans CLAUDE.md), `doc/architecture.md`,
`doc/engine-changes.md` et `doc/history.md` ; les défauts ouverts dans `doc/known-bugs.md`.
Ici : seulement ce qui reste à faire, à essayer ou à décider.

## Où on en est

- (11/12) : **conversion nombre -> texte sans division 64 bits** (changement moteur AQ) :
  `String(21.5)` Teensy 28 -> 5,5 µs, Open Nextion 26 -> 12,5 µs ; la Teensy et l'Open
  Nextion portent ce firmware. Raccourci B accepté en principe, pas écrit.
- (11/12) : **opcodes fusionnés appliqués** (changement moteur AP) ; mesurés sur l'Open
  Nextion et aqua, Teensy flashée et mesurée (−17 % / −29 %).
- (10/12 soir – 11/12) : **recherche de vitesse** (rien dans le moteur du dépôt, tout en
  copies jetables dans `temp/`) : essais copy-and-patch (écarté), comptage des lectures
  de propriétés, profil natif des fonctions intégrées, opcodes fusionnés, placement
  du code. **Fait dans le dépôt** : cache d'instructions de 32 Ko et PSRAM à 80 MHz
  pour l'Open Nextion, la YD et la DevKitC (`uibench` −48 à −52 % depuis le départ de
  l'objectif) ; nouvelles règles de commentaires (`doc/coding-rules.md` : ASCII, pas
  de renvoi à un document, pas de « qui a décidé », pas d'appelant nommé) appliquées à
  106 sources par un agent (build et 149 tests OK) ; décision « Direct paths of the
  built-in functions » (accordée, pas faite). Détail : « Moteur et vitesse » ci-dessous.

- (10/12, après-midi) : **`qjsx build` / `mklib` affichent version et temps** ;
  **changement moteur AJ** (entiers courts lus sans `js_atod` : −33 % sur la carte) ;
  **AK** (tables des modules libérées après le démarrage d'un paquet : −3,1 Ko) ;
  **modules recollés par `mklib`** (`qjsx:glue`, `stdlib/ui` en un seul module :
  −3,0 Ko de plus). Open Nextion : firmware normal avec AJ et AK, `uibench` installé.
  Le placement du code peut faire doubler le temps d'une même opération sur la carte
  (témoin d'AJ : décimaux 70 / 110 / 150 ms selon le firmware).
- (09/12) : **passe de style de tout `host/js`** (règles du 09/12 de
  `doc/coding-rules.md`) ; nouveaux modules `qjsx:packages` et `qjsx:inflate` ; CRC en C
  dans `sys/crypto` (`crc32`, `crc16ccitt`) ; `qjsx.json` en JSONC ; une fonction trop
  longue pour un SET_STOPS n'empêche plus de déboguer son module ; `CLAUDE.md` réduit
  (`doc/decisions.md`, `doc/boards.md`). Suite Debug 143/143. **À faire** : passe de style
  de `lib/stdlib` et du jumeau ; `working_on.md` 29 à 42 ; reflasher les cartes (CRC, 25,
  27). Détail : `doc/prompt-reprise.md`.
- (08/12) : **revue du débogueur et de l'agent** (`working_on.md`) : points 1 à 24 et 28
  corrigés, chacun avec son test écrit d'abord (`doc/history.md` 08/12) ; changements
  moteur AC (constantes booléennes, code mort), AD (pause sur exception à la bonne
  ligne), AE (pas à pas après un getter / `...args` / `for...of`, mesuré : rien sur le
  PC, +1-2 % sur les chemins lents de l'Open Nextion), AF (début d'une chaîne lu en
  place), AG (relance d'un `finally` signalée une fois), AH (`process.exit()` en pause
  sur exception). Protocole : chaînes et BigInt longs par handle, pages `START` / `NEXT`
  (GET_STACK / GET_SLOTS / GET_PROPERTIES), groupe console borné à 256 et libéré en fin
  de session, envois abandonnés au HELLO, fichier temporaire unique et réservé
  `/data/.qjsx-write.part`. `board::dataUsage()` (place utilisée selon LittleFS),
  `common/runtime/paths.*`, `doc/glossary.md`. **À faire** : reflasher les cartes
  (firmwares et outil de la même version ; premier build ESP32 avec `reconfigure`,
  RP2350 / Teensy `configure`), la section « mineurs » de `working_on.md` (réponse
  perdue rejouée, 25-27, 29-32) et les points 33-34 trouvés en chemin.
- (07/12, soir) : **changement moteur AB**, 21 corrections reprises de QuickJS amont
  et de PrimJS (`doc/engine-changes.md` AB) ; l'itérateur d'un tableau dense lu
  directement (`for...of` −40 %) ; `BigInt.asUintN` (AA) ; `doc/upstream-watch.md` ;
  `device/board` `description()` ; `stdlib/touch` `calibration` ; démos `demos/`
  (calculatrice de la Tab5, thermostat de l'Open Nextion). AB testé sur l'Open Nextion.
- Derniers travaux (07/12) : **`stdlib/ui` écrit et essayé** (jumeau de l'Open Nextion
  et la carte ; `tests/ui.test.js` 82 contrôles ; guide
  `guides/ui.md` du manuel ; `doc/architecture.md` 5.4). **`Display.polyline()`**
  (commande `KIND_POLYLINE` 7 de `sys/draw`, firmware de l'Open Nextion reflashé ;
  `tests/clip.test.js` 15). `Display.rect()` tient compte de l'origine. Outil d'essai
  `tools/bench/twinshot.js` : captures PNG de l'écran du jumeau et doigts joués, sans
  navigateur. Choix validés par l'utilisateur : `onChange(valeur, composant)`,
  `List.onClick(e)` avec `e.index` / `e.item`, `textAlign`, option `children`, `Canvas`
  `draw(ctx, width, height)` en coordonnées locales. Corrigé le même jour : l'élagage
  du build cassait un nom importé et non utilisé (`doc/history.md` 07/12 ; complément
  du changement W du moteur). Les tests d'origine du moteur tournent de nouveau
  (`C:\temp\qjs-engine-test` reconfiguré, lien avec `LDFLAGS=-static`).
- (05/12) : version 0.3.2 en cours. Neuvième carte, l'**ITEAD Open Nextion 3.5**
  (ESP32-S3, ST7796 + CST826 lu comme un FT6336, COM38) et son jumeau ;
  **`stdlib/scroll`** (`ScrollView` avec élan, `Display.setOrigin` / `setClip`) ;
  tactile sondé à 10 lectures / s au repos ; conversions de nombres de jsbind lisant le
  tag directement.
- (01/12) : **release 0.3.1** ; outil Linux x86-64 et Arm 64 bits construit et testé
  là-bas ; **ESP32-C6**, première puce à un cœur (carte du client, hors git) et son
  jumeau ; nombre de bus I2C et de canaux RMT donnés par la carte dans le jumeau.
- (19/11) : **release 0.3.0** (première, pour testeurs : flux de release GitHub par tag,
  mentions des licences, outil Windows en UCRT64 + gcc 16.2, `tools/release.sh`,
  CHANGELOG.md) ; **`qjsx flash`** (flasheur ESP32 en JS, `serial.setSignals` /
  `setBaudRate`) ; `platform::Signal` réveille tous les fils (blocage I2C corrigé) ;
  cartes sous Linux (DRM, tactile du noyau) ; kit Waveshare ESP32-P4 7" ; `capHeight`.
- (18/11, soir) : **carte sous Linux**, la STM32MP157-DK2 (OpenSTLinux,
  armv7l). Pas de firmware : l'outil `qjsx` compilé en croisé (`premake5 ... --cross=linux-arm`,
  `bin/linux-arm/Release/qjsx`, statique) y tourne en `qjsx agent --screen /dev/dri/card0
  --touch /dev/input/event1` : écran par DRM, tactile du noyau, `Display` et `Touch` de
  type `"builtin"` ; débogueur 72/72, proxy 33/33, cdp 53/53 par TCP ; une démo d'interface.
  `--screen-size` (image centrée dans un mode plus grand, tactile converti) essayé sur la
  DK2 en 400x600. Souris jouée comme un doigt, avec curseur : écrite, PAS essayée.
  Correctif du modèle gt911 du jumeau (file de rapports). Doc : `doc/architecture.md` 5.5
  « A Linux board ». Suite : Raspberry Pi 4 B (HDMI + souris), voir « Ports ».
- Derniers travaux (18/11) : images de l'écran (PNG importé `with { type: "image" }`,
  converti par `qjsx build` : RLE par ligne, alpha sur les bords, tramage ;
  `lcd.image()` / `drawImage()`), essayé sur la WT32-SC01 et dans
  le jumeau. Puis la M5Stack Tab5 (ESP32-P4 v1.0, COM30) : firmware minimal, liaison de
  l'agent sur l'USB Serial/JTAG ; débogueur 72/72, proxy 33/33, cdp 53/53. Écran intégré
  (ILI9881C, MIPI-DSI, `type: "builtin"`) fait : plein écran 116 ms, zone 300 x 60 ~4 ms
  (232 images/s, JS 91 %), puis rendu dans une tâche : 185-189 images/s, JS 60 %. Reste
  sur la Tab5 : PPA pour la rotation, double image, alléger le côté JS d'une image (~3 ms) ; radio (ESP32-C6 en SDIO) ;
  fréquence du PWM à vérifier ; jumeau.
  Puis le tactile (`stdlib/touch` : GT911 de la Tab5, démarré par son firmware, et FT6336
  de la WT32-SC01), essayé sur les deux cartes ; démo façon LVGL ; dans le
  jumeau, modèles `ft6336` et `gt911` touchés à la souris (un doigt),
  `tests/touch.test.js`. Article LinkedIn, sa couverture et son schéma écrits (hors git).
  Puis le jumeau de la Tab5
  (écran intégré dessiné en mémoire, GT911 ; `tests/tab5.test.js`) et le correctif du
  lecteur de bytecode (modification Z). L'écran réel de la Tab5 vérifié avec le firmware
  reflashé (`flushScreen` par zone) ; son rétroéclairage réglable (PWM sur G22, curseur
  de la démo) vérifié sur la carte ; celui de la WT32-SC01 aussi (PWM sur
  GPIO23, une démo, qui tourne sur la carte et dans son jumeau).
- (17/11) : écran de la WT32-SC01 (`stdlib/display` + `sys/draw` : liste
  de commandes rendue par bandes pendant l'envoi SPI, texte avec polices LVGL lues en
  flash, arcs, rectangles arrondis ; 15,5 images/s sur deux jauges), import de fichiers en
  octets (`with { type: "bytes" }`), `device/dac` et ses cadrans dans le jumeau, jumeau de
  la WT32-SC01 avec son écran et un SPI qui prend le temps du fil.
- Avant : mémoire et vitesse des cartes sans PSRAM (tas JS en région, paquet
  exécuté en place, constantes du compilateur, élagage des déclarations inutilisées au
  build, `await` sans allocation, stock d'états des fonctions async), port Teensy 4.0
  (jalons 1 à 3 + `device/pwm`), profileurs (`qjsx profile`, profileur C de la Teensy),
  passe des règles de codage.
- Carte cliente : application réécrite en JS avec `stdlib/tasks`, fil JS chargé à 27 % ;
  son programme a ensuite été remplacé par les bancs de mesure (à réinstaller au besoin).
- Prochaines pistes : chemin d'appel de jsbind sans `thread_local`, placement du code
  chaud guidé par profil (Teensy, peut-être ESP32), marche 3 du paquet en place, puis le
  chargement paresseux des fonctions ; passe RP2350 (`device/board`, `/data`, mesures
  mémoire) ; essais sur carte des modules jamais branchés (ADC, I2C, UART).

## À faire rapidement (utilisateur)

- [ ] **`device/spi`, suite** : essayé sur l'écran de la WT32-SC01 (fait) ; reste Teensy
      (LPSPI) et RP2350, et la lenteur de `transactionSync` (1,3 ms + 0,35 ms par segment :
      la conversion des segments, à confirmer) si un programme en a besoin.
- [ ] **Écran, suite** : tactile fait (reste : plusieurs doigts dans le jumeau, gestes) ;
      images : JPEG plus tard,
      PNG entrelacé refusé, import d'une image dans une bibliothèque non essayé ;
      vérifier le modèle `st7796-320x480` du jumeau contre la fiche du ST7796
      (known-bugs.md) ; d'autres contrôleurs (ILI9341, ST7789…) : une entrée de `TYPES`.
- [ ] **DAC, suite** : mesurer la sortie sur la WT32-SC01 (démo installée :
      GPIO25 à 1,00 V, rampe sur GPIO26 ; la démo du dossier est depuis un sinus 2 Hz
      de 0,7 à 2,8 V sur GPIO25 et une rampe d'1 s sur GPIO26, pas redéployée sur la
      carte ; vérifier que ces broches sortent sur un
      connecteur) ; les valeurs de `boards/esp32-devkitc-wroom32.json` écrites de mémoire
      (à vérifier) ; le JSON de jumeau de la WT32-SC01 est fait (`boards/wt32-sc01.json`).
      Plus tard : `play()` en DMA, `tone()`
      (générateur de sinus de l'ESP32).
- [ ] **WiFi** : `device/wifi` (API ACCORDÉE, CLAUDE.md « device/wifi ») ; composant
      `esp_wifi` à ajouter aux REQUIRES (minimal build).
- [ ] **`sys/net` sur les cartes** : le TCP de `sys/net` (aujourd'hui PC seulement) sur
      lwIP, au-dessus du WiFi ; ensuite le lien de l'agent en TCP sur WiFi (jeton dans
      HELLO) et peut-être UDP.
- [ ] **Passe « erreurs de l'API JS »** (règles ACCORDÉES, CLAUDE.md « Errors of the JS
      API ») sur tous les modules, par jsbind : codes uniques (`EBADF` pour un objet fermé),
      une méthode à promesse ne lève jamais (tout est rejeté), entiers stricts
      (`RangeError`) ; aussi, à confirmer : champs du matériel en lecture seule, « Illegal
      constructor », `close()` immédiat, `onX(null)`, alignement sur Node. Vérifier le
      programme de la carte cliente après. Détail : known-bugs.md « Found while writing the
      typings ».

## Moteur et vitesse

- [ ] **Interpréteur 15 % plus rapide** (utilisateur, 10/12 : un objectif à viser, pas un
      chiffre attaché à un banc ; « une optim logique vaut 1000 optims de compilo » : les
      options de compilation et le placement du code sont laissés de côté). Analyse de
      `core/interpreter.c` faite le 10/12, rien de codé.
      Repères ACCORDÉS (10/12), chacun avec un binaire témoin : le microbench de Bellard
      sur le PC (la boucle, test par test) et `uibench` sur l'Open Nextion (un vrai
      programme ; 96,4 ms par image le 10/12).
      Ordre ACCORDÉ (10/12) :
      1. les pistes sans changement de bytecode, une par une, chacune mesurée seule :
         - FAIT le 10/12 (changement moteur AL) : `OP_div` de deux entiers qui tombe
           juste, calculée en entiers ; Open Nextion 3,1 -> 0,25 µs par division juste,
           3,2 -> 2,6 µs pour les autres ; `tools/bench/div-bench` ;
         - FAIT le 10/12 (changement moteur AM, mesuré à part d'AL) : `OP_mod` avec
           un opérande négatif calculé en entiers ; Open Nextion 3,5 -> 0,21 µs, PC
           33 -> 2,5 ns ;
         - `Uint8Array` / `Int16Array` / `Int32Array` lus et écrits sur place dans
           `get_array_el` / `put_array_el` (aujourd'hui un appel à `JS_GetPropertyValue`) ;
         - `length` d'une chaîne (aujourd'hui le chemin lent général) et d'un tableau
           (aujourd'hui une recherche par hachage) ;
         - comparaisons avec un flottant sur place (aujourd'hui `js_relational_slow`) ;
         - appel direct d'une fonction native depuis `OP_call` / `OP_call_method`
           (aujourd'hui `JS_CallInternal` puis `js_call_c_function`) ;
         - interruptions interrogées aux sauts arrière et aux appels seulement (pause du
           débogueur à vérifier) ;
      2. les opcodes fusionnés (BC_VERSION ; plan à présenter avant tout code) : champ
         d'une variable locale (`this.x` : un dispatch et deux mises à jour du compteur de
         références en moins), comparer et sauter, atome de `get_field` sur 16 bits.
         AVANT de les concevoir : compter les opcodes et les paires d'opcodes exécutés.
         FAIT le 10/12 (changement moteur AN, build de mesure `--opcode-stats`,
         `uibench` 3 cas + thermostat dans le jumeau) : 1er opcode partout
         `set_loc_uninitialized` (5 à 8 %, paire avec lui-même 3 à 6 %) : les
         `let` / `const` mis en zone morte à l'entrée de leur portée même quand le
         changement N a prouvé qu'aucun accès ne peut précéder l'initialisation (le
         « XXX » de Bellard dans `resolve_labels()`) : FAIT le 10/12 (changement moteur
         AO, compilateur seul) : plus aucun `set_loc_uninitialized` dans `uibench` et le
         thermostat, −5 à −8 % d'instructions, Open Nextion `scroll` 95,4 -> 93,4 ms /
         image, `text` 28,5 -> 27,9 ; le débogueur montre `undefined` avant la
         déclaration (accepté) ; puis `get_field` 7-8,5 % (paires
         `get_arg0/1 get_field`, `get_loc0 get_field` : 4 à 6 % des paires) ;
         `get_private_field` 2,2-2,7 % (champs `#` de `stdlib/ui`), sans chemin rapide
         dans l'interpréteur. Tableaux typés : peu utilisés (`put_array_el` 0,2 à 1,9 %),
         piste mise en bas de la liste (utilisateur, 10/12) ;
         profil natif dans le jumeau FAIT le 10/12 : `__nativeProfileStart` /
         `__nativeProfileStop` sur Windows (build `--native-profiler`,
         `host/platform/native_profiler_host.cpp`, noms par
         `tools/profile/native-profile.sh`) ; `uibench` 60 s par cas, parts du temps
         de travail (le jumeau attend le fil SPI simulé 89 à 98 % du temps) :
         `JS_CallInternal` 27,5 / 32,5 / 42,1 % (text / press / scroll),
         `find_own_property` 8-10 %, `JS_DupValue` 6-9 %, `JS_FreeValue` +
         `JS_FreeValueRT` + `set_value` 5-10 %, `__js_malloc` + `__js_free` 2-7 %,
         promesses 1-5 % (un `show()` async par image) ; thermostat : trop peu
         d'échantillons (259) pour conclure. Sur le PC, pas sur la carte ;
      3. en dernier, si les appels pèsent encore : appels JS -> JS sans récursion C (très
         gros : pile JS à part, exceptions, générateurs / async / constructeurs restent
         récursifs, débogueur à repasser).
      BILAN du 11/12 (même programme, état du départ = commit 396c6ef reconstruit,
      chaque firmware avec les paquets de l'outil de son époque) :
      | | ON départ | ON maintenant | aqua départ | aqua maintenant |
      | `uibench` `text` (ms) | 27,9 | 13,3 (−52 %) | pas d'écran | pas d'écran |
      | `uibench` `scroll` (ms) | 96,3 | 50,0 (−48 %) | | |
      | `process` (µs) | 3 230 | 3 080 (−5 %) | 3 240 | 3 100 (−4 %) |
      | `search` / `bubble` | 1 520 / 20 250 | 1 530 / 19 750 | 1 510 / 20 200 | 1 530 / 20 250 |
      | `split` (µs) | 49 | 22 | 59 | 21,5 |
      | `toFixed(1)` (µs) | 25,5 | 8,5 | 8,0 | 17,5 |
      | template (µs) | 10 | 9,5 | 9 | 23,5 |
      | `slice(-4)` (µs) | 108,5 | 29,5 | 143 | 136 |
      ON maintenant = cache 32 Ko + PSRAM 80 MHz + AL/AM/AO + `stdlib/ui` allégé.
      Sur aqua (16 Ko gardés) : les boucles −4 %, et des écarts de 2 à 3× dans les
      DEUX sens sur des fonctions intégrées (placement du code dans le cache de
      16 Ko : `split` −64 %, mais `toFixed` et les gabarits ×2) ; `stdlib/ui` allégé
      n'y est pas mesurable (pas d'écran).
      Les pistes qui ajoutent du code dans la boucle peuvent ralentir les cartes
      (`JS_CallInternal` 25 Ko, cache de 16 Ko du S3) : deux firmwares comparés à chaque
      fois. Pas su : la part du temps de `uibench` passée dans la boucle (un profil dans
      le jumeau, sur le PC, la donnerait).
      Écartées pour cet objectif : `-fira-region=one` sur l'ESP32 (non essayé, −10 % sur
      la RP2350), options GCC des sauts calculés, cache d'instructions de 32 Ko, LTO sauf
      `interpreter.c`, compilation guidée par profil, boucle en IRAM, opcodes rares sortis
      de la boucle.

- [ ] **Pistes de vitesse vues le 10/12 au soir, non retenues pour l'instant** : mise
      en ligne des petites fonctions au build, appel natif court (les deux pistes du
      TODO réunies), objets créés avec leur forme finale, `forEach` / `map` en boucle
      gardée, gabarits de chaînes (`` `a${b}` `` = `"a".concat(b)` aujourd'hui) en un
      opcode ; et prendre le programme de la carte cliente comme banc de référence au
      lieu de `uibench` (l'affichage n'est pas le cas le plus fréquent, utilisateur).
      Le copy-and-patch a été essayé et ÉCARTÉ le même soir (decisions.md
      « Copy-and-patch » : −34 % sur la carte pour 61 fois la taille du bytecode) ;
      leçon de l'essai : sur les cartes à PSRAM, le dispatch n'est qu'un tiers du temps
      d'une boucle, le reste est l'attente des données (objets, tableaux, formes en
      PSRAM).
- [ ] **EN RÉSERVE (utilisateur, 10/12 : « c'est gros donc pas maintenant ») : une
      machine à registres au lieu de la pile.** Le bytecode à pile copie chaque
      opérande sur la pile pour le reprendre aussitôt ; chaque copie d'un objet touche
      son compteur de références (une écriture dans l'objet, en PSRAM). Des instructions
      qui nomment leurs opérandes (`get_length t0, samples` ; `jump_if_ge i, t0, 55`)
      font le tour de la boucle de l'essai copy-and-patch en ≈ 9 instructions au lieu
      de 23, sans les 8 changements de compteurs sur `samples` et `stats`. Traduction
      pile -> registres au build, sur le PC (pas de compilateur sur la carte). Très
      gros : jeu d'instructions, interpréteur, débogueur ; taille de la boucle de
      l'interpréteur à vérifier (cache de 16 Ko). Lua 5.0 et Dalvik ont fait ce choix.
- [ ] **Idées du 10/12 au soir, en discussion (rien de codé)** :
      1. le build applique lui-même les règles du manuel (good-practices.md « Code
         that runs often », E / F / G : −23 à −28 % par image faites à la main dans
         `stdlib/ui`) à tout programme, grâce au monde fermé (pas d'`eval`, de
         `Function()` ni d'`import()` sur la carte : le build PROUVE que `Math.min` ou
         l'itérateur des tableaux ne sont pas remplacés) : `Math.min/max` en
         instruction (ÉCARTÉ, utilisateur, 11/12 : « oublie Math.min c'est naze »),
         `for...of` d'un tableau sans objet itérateur, objet qui ne sort
         pas de sa fonction remplacé par des variables locales, petites fonctions mises
         en ligne ;
      3. **objets intégrés hors de la RAM** (idée de l'utilisateur, 10/12 : « mon idée
         de gel c'était pour les foutre hors RAM ») : `Math`, les prototypes, leurs
         fonctions, leurs formes, construits à l'avance et gelés en flash, comme les
         noms le sont déjà (changement P). Un programme vide prend 62 à 65 Ko de tas JS
         sur aqua (région de 240 Ko). Gelés = jamais modifiés, donc ni montée ni
         contrôle à la lecture ; le monde fermé permet au build de signaler une
         écriture vers un objet intégré. Ce qui compose ces 62 Ko (objets intégrés,
         vide des arènes de 4 Ko, autre) : pas mesuré (mesure proposée, « pas
         maintenant », utilisateur, 10/12) ;
      4. **« tu as déjà cherché x dans this et tu ne l'as pas trouvé »** (idée de
         l'utilisateur, 10/12) : un appel de méthode cherche d'abord dans l'objet
         (toujours un échec), puis remonte les prototypes, recherche complète à chaque
         niveau. Retenir l'échec dans la FORME (partagée par toutes les instances d'une
         classe ; un ajout de propriété donne en général une autre forme, mais QuickJS
         modifie en place une forme tenue par un seul objet : `add_shape_property()`,
         seul endroit où une forme change, effacerait sa mémoire), et avec lui où `x` a
         été trouvé (prototype, numéro). Ce second point
         peut devenir faux (méthode remplacée, ajoutée plus bas) : il faut le vérifier,
         SAUF si les prototypes sont gelés (idée 3, et pour les classes du programme le
         build peut prouver qu'on ne les modifie pas) : alors rien à vérifier, jamais.
         Proche du cache de propriétés écarté le 12/11, mesuré SUR LE PC SEULEMENT.
         Stockage (utilisateur, 10/12 : « une table globale plutôt que pour chaque
         shape ») : une table globale de taille fixe (256 à 512 entrées de 16 octets :
         numéro de forme, atome, objet qui porte la propriété, case), en RAM interne
         même sur les cartes à PSRAM ; chaque forme reçoit un numéro unique à sa
         création, renouvelé quand `add_shape_property()` la modifie en place : une
         forme libérée ou modifiée ne retrouve jamais ses anciennes entrées ; l'objet
         porteur reste vivant tant que la forme existe (la forme tient son prototype,
         qui tient le sien). Une entrée n'est écrite que si tous les prototypes
         traversés sont gelés (un bit dans l'objet, posé pour les objets intégrés et
         pour les classes que le build prouve non modifiées). Autre stockage
         (utilisateur, 10/12 : « juste 10 entrées par shape, qui tournent ») : une petite
         table par forme, allouée à la première remontée, effacée par
         `add_shape_property()`, libérée avec la forme (pas de numéro unique) ; piège du
         tourniquet : une classe qui appelle en boucle plus de méthodes que d'entrées ne
         trouve plus rien (11 noms en cycle sur 10 entrées : 0 %) ; variante sans ce
         piège : 8 ou 16 cases indexées par le numéro de l'atome (une seule case à
         regarder). Suite de la réflexion (10/12) : (a) branché seulement après l'échec
         dans l'objet : rien ne change pour une propriété propre ; (b) au lieu de geler,
         une « époque » des prototypes (comme la « validity cell » de V8) : un bit « sert
         de prototype » dans l'objet, toute écriture, ajout, suppression ou changement
         de prototype sur un tel objet incrémente un compteur global ; une entrée retient
         l'époque et ne sert que si elle n'a pas changé ; les prototypes ne changent
         qu'au démarrage : standard, rien à geler ni à prouver ; coût : un test de ce bit
         dans les chemins d'écriture, `put_field` rapide compris ; (c) VÉRIFIÉ dans le
         moteur : un tableau est « exotique » (`is_exotic`, `core/objects.c`), donc
         `arr.push` / `indexOf` / `slice` passent AUJOURD'HUI par le chemin lent
         général (`JS_GetPropertyInternal`) à chaque appel (le « XXX » de Bellard dans
         GET_FIELD_INLINE) : la mémoire par forme vaut aussi pour eux, le nom n'étant
         pas un index ; (d) chaînes et nombres (`s.indexOf`, `n.toFixed`) : pas de
         forme, même chemin lent ; une petite table par classe de valeur simple (String,
         Number), même époque. RAM sur une carte sans PSRAM (estimations, nombre de
         formes non mesuré) : par forme, 16 cases de 8 octets (atome, pointeur vers la
         propriété : valable tant que l'époque n'a pas bougé) + l'époque ≈ 136 o par
         forme active (≈ 30 : une par classe utilisée, UNE seule pour tous les
         tableaux, qui partagent `ctx->array_shape`) ≈ 4 Ko, plus un pointeur de 4 o
         dans CHAQUE forme (quelques centaines : 1 à 2,5 Ko) ; table globale de 128 à
         256 entrées de 12 o (forme, atome, propriété) = 1,5 à 3 Ko FIXES, rien par
         forme (un bit « a des entrées » : une telle forme libérée vide la table, rare,
         ce sont des formes de classes), une seule époque pour toute la table (changée :
         table vidée). CHOISI (utilisateur, 10/12) : la table globale, gardée juste par
         l'époque des prototypes (standard, pas de gel). Les accesseurs (`get` / `set`
         d'un prototype) restent au chemin normal (utilisateur, 10/12). Taille de la
         table : à décider sur mesure (hits simulés pour 64 à 512 entrées).
         MESURÉ le 10/12 au soir sur aqua (firmware de comptage, copie jetable du
         moteur ; programme de carte synthétique en 4 phases de 2000 tours : classes
         = capteurs et contrôleur à méthodes, chaînes = trames découpées, tableaux =
         tampon de mesures, mélange) : part des lectures `get_field` qui remontent aux
         prototypes : classes 44 %, mélange 25 % ; qui prennent le chemin lent : chaînes
         68 % (valeurs simples), tableaux 71 % (objet exotique), mélange 29 %. Mais en
         TEMPS : remontées 6,1 % de la phase classes (0,4 % du mélange), chemin lent
         2,7 à 3,5 % des autres phases. Table simulée : 92 à 100 % de réussite dès 64
         entrées, 100 % à deux places dès 64. La table regagnerait donc au mieux une
         partie de 3 à 6 % : PEU, sur ce programme. Gain sur la carte
         inconnu : compter les niveaux de prototypes et les maillons parcourus par
         accès (construction de mesure dans le jumeau) ;
      5. **les propriétés dans le même bloc que l'objet** : aujourd'hui un objet = deux
         allocations (`JSObject`, puis `p->prop` ailleurs, `JS_NewObjectFromShape`) ;
         un seul bloc avec `p->prop` juste derrière l'en-tête, un tableau séparé
         seulement quand l'objet grandit : une allocation, une libération, une
         indirection et une ligne de cache de moins par objet ; pas de BC_VERSION.
      2. les objets du démarrage (classes, prototypes, fonctions, tables, arbre d'une
         page) calculés sur le PC et figés dans le paquet, lus en place en flash :
         RAM, démarrage immédiat, plus d'écriture de compteur de références (objets
         immortels, changement P). Idée de l'utilisateur : immuables par défaut,
         « montés » en RAM à la première modification (rare). Difficulté : l'identité
         (tout pointe vers l'adresse en flash). Pistes : table d'ombres (un contrôle à
         chaque lecture), preuve au build (pas de contrôle, l'indécidable reste en
         RAM), ou le MMU de l'ESP32 (copie d'une page flash en PSRAM et remappage à la
         même adresse, comme `fork()` : lectures sans contrôle, un test d'adresse
         seulement sur les chemins d'écriture ; impossible sans PSRAM : la RAM interne
         n'est pas derrière le MMU). À régler aussi : le ramasse-miettes (objets figés
         hors de ses listes ; une page montée peut pointer vers la RAM : à parcourir).
- [x] **`String(nombre à virgule)` lent : A APPLIQUÉ le 11/12** (changement moteur AQ,
      `engine/qjsx/dtoa.c`). Cause (profil natif de la Teensy, `String(21.5)`) : 41 %
      dans la division 64 bits logicielle de libgcc (`__udivmoddi4`, `__aeabi_uldivmod`),
      une par zéro de fin retiré (15 pour 21.5) plus celles de `mp_div1`. Fait : zéros de
      fin retirés par multiplication (inverse de 5 modulo 2^64), `mp_div1` en 32 bits
      quand le reste est nul. Texte identique (446 millions de conversions comparées à
      l'original, tests de Bellard OK). `String(21.5)` : Teensy 28 -> 5,5 µs, Open
      Nextion 26 -> 12,5 µs, PC 125 -> 56 ns ; `String(1/3)` : 29 -> 11 / 25 -> 22.
- [ ] **`String(nombre)` : raccourci B, principe ACCEPTÉ le 11/12, pas écrit** (voir
      `doc/decisions.md`, « Number to text ») : un seul essai à J décimales (le plus
      grand J avec |d|×10^J < 2^40), vérifié par une division ; sinon le code de Bellard.
      Gain attendu surtout sur l'ESP32-S3 (doubles en logiciel : 12,5 -> ~2-3 µs).
      Question ouverte : un nombre qui échoue paierait ~2-3 µs de plus sur l'ESP32-S3.
- [x] **Opcodes fusionnés `loop_lt_length` et `cmp_jf8` : APPLIQUÉS le 11/12** dans le
      moteur du dépôt (changement moteur AP, passe `compiler/fuse.c` à la compilation,
      BC_VERSION 0x48, test `tests/fused.test.js`, 150 tests Release et Debug, tests de
      Bellard OK). Mesures (avant = bilan du matin) : Open Nextion `process` 3 080 ->
      2 590 µs (−16 %), `search` 1 530 -> 1 060 (−31 %), `bubble` −2 %, `uibench`
      inchangé ; aqua pareil (−16 %, −31 %, −2 %). PC : `process` 22,8 -> 18,2 µs,
      `search` 12,0 -> 7,8. Teensy (même firmware, bancs compilés sans la passe puis avec, alternés deux
      fois) : `process` 950 -> 790 µs (−17 %), `search` 470 -> 335 (−29 %), `bubble`
      6 500 -> 6 300 (−3 %). `String(21.5)` 28 µs sur la Teensy, plus lent que sur
      l'ESP32 (24) alors que le reste va 3× plus vite : à regarder. Restent en réserve
      `get_loc_field` et `this.#x` (gains dans le bruit du placement).
- [ ] **Nouveaux opcodes fusionnés : ESSAI FAIT le 11/12** (copie jetable `temp/ops`,
      rien dans le code de qjsx) : deux opcodes réécrits AU CHARGEMENT, de la même
      taille que la suite qu'ils remplacent (aucun décalage de sauts ni d'infos de
      débogage) : `loop_lt_length` (`get_locI get_locA|get_argA get_length lt
      if_false8` : le test d'une boucle à index) et `cmp_jf8` (comparaison puis
      `if_false8`, la sorte de comparaison dans un octet). Contrôles de justesse OK
      (chaînes, getters qui lèvent, NaN, -0, ==, tableau qui grandit). PC : boucle
      −13 %, mais `cmp_jf8` +23 % (le `switch` sur la sorte brouille la prédiction
      des sauts du PC). OPEN NEXTION (PSRAM 40 MHz ; témoin = même copie sans
      fusion, bytecode copié en RAM dans les deux) :
      | | sans | boucle | compar. | les deux |
      | `process` (µs) | 3 120 | 2 680 (−14 %) | 2 970 (−5 %) | 2 570 (−18 %) |
      | `search` (µs) | 1 520 | 1 080 (−29 %) | 1 470 (−3 %) | 1 070 (−30 %) |
      | `bubble` (µs) | 20 200 | 20 300 | 19 500 | 19 500 (−3,5 %) |
      | `uibench` `text` (ms) | 23,1 | 22,6 | 23,1 | 23,2 |
      | `uibench` `scroll` (ms) | 74,2 | 71,5 | ≈ 72,3 | ≈ 73,9 |
      Ajoutés ensuite (même essai) : `get_loc_field` / `get_arg_field` /
      `get_loc8_field` (lecture d'une propriété d'une variable sans copie) et
      `get_private3..6` (`this.#x` : `this`, le nom privé et `get_private_field` en
      une instruction, sans copie ni appel à `JS_GetPrivateField`) ; contrôles OK
      (getter qui réaffecte la variable, champ privé absent -> TypeError) :
      | | sans | lecture | `this.#x` | 3 (boucle+compar.+lecture) | les 4 |
      | `process` (µs) | 3 120 | 2 850 (−9 %) | 3 200 | 2 300 (−26 %) | 2 420 (−22 %) |
      | `search` (µs) | 1 520 | 1 530 | 1 570 | 1 070 (−30 %) | 1 090 (−28 %) |
      | `bubble` (µs) | 20 200 | 20 200 | 21 000 | 19 500 | 20 400 |
      | `uibench` `text` (ms) | 23,1 | 23,6 | 22,1 (−4,3 %) | ≈ 23,0 | ≈ 22,9 |
      | `uibench` `scroll` (ms) | 74,2 | 74,7 | ≈ 69 (−7 %) | 71,5 | ≈ 69,7 (−6 %) |
      Fusions faites dans `stdlib/ui` + `uibench` (cas `scroll`) : 26 boucles, 475
      comparaisons, 1 979 lectures, 702 `this.#x`. Les gains NE S'ADDITIONNENT PAS :
      `this.#x` seul fait mieux sur `text` que les quatre ensemble, et les boucles
      sans `#x` ralentissent un peu avec `this.#x` seul ; `JS_CallInternal` ne grossit
      presque pas (29 330 -> 29 358 octets) : c'est le PLACEMENT des opcodes chauds
      dans la fonction qui change (cache de 16 Ko), pas sa taille. Bruit ±2 %.
      Gros gain sur les boucles à index (−18 à −30 %), rien de net sur `uibench`
      (±2 % de bruit) : son temps n'est pas dans ces boucles.
      PLACEMENT DU CODE (creusé le 11/12, à la demande de l'utilisateur ; même copie,
      sans fusion) : profil natif de `uibench` `scroll` : `JS_CallInternal` 60 % du
      temps de la tâche JS ; 80 % du temps de l'interpréteur dans 29 opcodes = 6 Ko
      de code, mais éparpillés sur les 18 premiers Ko de la fonction (29 Ko) ; 90 %
      du temps de la tâche dans 512 lignes de 32 octets = 16 Ko, la taille exacte du
      cache (16 Ko, 8 voies, 64 ensembles), mais mal réparties : 26 ensembles sur 64
      en reçoivent plus de 8 (jusqu'à 13), 56 lignes chaudes se chassent alors que la
      place totale suffirait. Le marquage des opcodes rares « froids » (attribut
      `cold` sur les étiquettes, `-freorder-blocks-and-partition`) ne range RIEN avec
      GCC Xtensa : pas de partie froide séparée, opcodes toujours dans l'ordre du
      source. BRUIT DE PLACEMENT mesuré, même logique, trois placements :
      | | d'origine | + profileur inactif | + marquage |
      | `process` (µs) | 3 120 | 3 205 | 3 415 |
      | `search` (µs) | 1 520 | 1 575 | 1 750 |
      | `bubble` (µs) | 20 200 | 21 000 | 23 070 |
      | `uibench` `text` (ms) | 23,1 | 22,5 | 20,5 |
      | `uibench` `scroll` (ms) | 74,2 | 69,5 | 65,3 |
      Le seul placement fait varier de ±10 %, en sens opposés pour les boucles et
      pour `uibench` : les écarts de moins de 10 % des essais de fusion ne sont pas
      fiables (le gain de `this.#x` seul était surtout du placement ; ceux des boucles,
      −18 à −30 %, restent au-dessus du bruit). Un bon placement existe : −12 % sur
      `uibench` `scroll` sans rien changer d'autre. `bubble` : la boucle
      intérieure (`j < list.length - 1 - i`) n'est pas reconnue. Suite discutée :
      `get_loc_field` / `get_arg_field` (lecture d'une propriété d'une variable sans
      copie ni addref / release : la variable tient l'objet ; chemin lent avec copie,
      un getter pouvant réaffecter une variable capturée), en écriture si la valeur
      est une variable ou une constante ; pour un appel de méthode, seul le dispatch
      est gagné.
      À REGARDER (utilisateur, 11/12 : « ce n'est pas normal que ça ralentisse ») :
      pourquoi les opcodes fusionnés RALENTISSENT le PC (`cmp_jf8` +23 % ; les trois
      fusions : `process` 21,6 -> 35,5 µs) alors qu'ils accélèrent la carte. Pistes :
      le `switch` sur la sorte de comparaison (prédiction des sauts), les variables
      partagées entre cas (`holder`, `atom` et l'étiquette commune `get_var_field`)
      qui peuvent changer l'allocation des registres de tout `JS_CallInternal`
      (`sp`, `pc` renvoyés en mémoire) ; à lire dans le code assembleur généré.
      LU le 11/12 (copie `temp/ops`) : le code de l'interpréteur est IDENTIQUE octet
      pour octet dans toutes les variantes (le réglage ne change que la réécriture du
      bytecode) ; seul `cmp_jf8` ralentit (lecture, boucle, `this.#x` : dans le bruit
      du PC, ±10 %). Deux causes dans son code : (1) le `switch` sur la sorte devient
      un saut indirect par table, commun à toutes les comparaisons, mal prédit quand
      un `>` et un `<` alternent ; (2) GCC remplace « sauter si faux » par une
      sélection sans branche (`cmove`) : l'adresse de l'opcode suivant dépend du
      résultat de la comparaison, le PC ne peut plus prédire et continuer. Sans
      `switch` (masque de 3 bits par sorte) : encore +30 % ; avec en plus une vraie
      branche (un `BREAK` par issue) : plus de `cmove`, `cmp_jf8` aussi rapide ou
      plus rapide que la paire d'origine (`process` 21,2 à 24,1 µs contre 22,4 à
      23,9 ; `search` 11,0 à 11,2 contre 11,8 à 12,7). Le Xtensa de la carte ne
      prédit presque rien : ces deux défauts ne lui coûtaient pas. Même forme à
      vérifier dans `loop_lt_length` (« if (!res) pc += rel »). Si ces opcodes
      entrent un jour dans le moteur, garder les deux commentaires écrits dans la
      copie (le masque à la place du `switch`, le `BREAK` dans chaque branche) :
      sans eux, un relecteur « simplifierait » le code et le ralentissement
      reviendrait.
- [ ] **Compteurs de références suspendus, nettoyés à un moment précis** (idée de
      l'utilisateur, 11/12, en discussion) : c'est le « comptage de références
      différé » (Deutsch et Bobrow, 1976) et l'« autorelease pool » d'Apple, vidé à
      la fin de chaque tour de la boucle d'événements. Les références de la pile et
      des variables locales ne sont plus comptées, seules celles du tas ; un objet
      dont le compte tombe à zéro va dans une liste de suspects au lieu d'être libéré ;
      la liste est vidée à la fin de chaque message de la boucle d'événements, quand
      aucun cadre JS n'est sur la pile (rien à parcourir ; une fonction async
      suspendue compte ses valeurs en se suspendant). Gain : les `JS_DupValue` /
      `JS_FreeValue` de la pile (11 à 19 % du profil du PC sur `uibench`, et ce sont
      des écritures dans les objets, en PSRAM sur la carte). Difficultés : TOUT le C
      de QuickJS suit la règle « qui possède la référence » (une fonction qui consomme
      sa valeur la libère) : chaque passage d'une valeur de la pile au tas doit la
      compter, chaque libération d'une valeur de la pile doit disparaître ;
      interpréteur, chemins lents, exceptions, fermetures, générateurs / async,
      débogueur, jsbind ; une seule erreur = objet libéré encore utilisé (plantage).
      Et la RAM : les objets morts attendent la fin du message (une longue boucle qui
      crée des objets temporaires les garde tous) : il faudrait aussi vider à
      d'autres moments, en parcourant les cadres de la pile (possible : ils sont
      chaînés). Très gros, risqué. Les opcodes qui lisent une variable sans la
      copier en prennent une partie, localement et sans risque.
- [ ] **Fonctions intégrées anormalement lentes sur la carte** (trouvé le 10/12 au
      soir, aqua, sans PSRAM) : temps d'une opération, carte / PC : la plupart 120 à
      160 fois plus lentes sur la carte (comme la boucle de l'interpréteur, 140×),
      mais `split(';')` d'une trame de 20 caractères 70 µs (427×), `slice(-4)` d'un
      tableau de 32 117,5 µs (421× : 28 000 cycles pour 4 valeurs), `push` + `shift`
      sur 32 20,5 µs (289×), `toFixed(1)` 14,5 µs (242×), `indexOf` sur 32 26,5 µs
      (215×), `includes` 30 µs, `String(21.5)` 24,5 µs, objet `{}` + une propriété
      7,5 µs. Mêmes ordres sur l'Open Nextion (PSRAM) : `slice(-4)` 136 µs, `split`
      58 µs. PROFIL NATIF d'aqua (10/12 au soir, copie jetable, 5 000 échantillons
      par opération ; la boucle du banc compte dans `JS_CallInternal`) :
      - `slice` : chemin général du standard. `JS_ArraySpeciesCreate`
        (`builtins/array.c`) cherche `constructor`, lit `Symbol.species` (un
        accesseur : appel C), appelle `new Array(n)` par le constructeur, puis chaque
        élément passe par `JS_CreateDataPropertyUint32` -> `JS_DefineProperty` (2,6 Ko)
        avec un `realloc` par ajout, puis `JS_SetProperty(length)` ; 80 % des
        échantillons répartis sur ≈ 40 Ko de code (cache de 16 Ko). Le moteur a
        pourtant `js_allocate_fast_array()`. Même `JS_ArraySpeciesCreate` pour `map`,
        `filter`, `splice`, `concat`, `flat`... ;
      - `split` : `js_string_split` + `JS_DefineProperty` par morceau + recherche de
        `Symbol.split` sur le séparateur (valeur simple : `JS_GetPrototypePrimitive`) ;
      - `indexOf` / `includes` : chaque élément passe par `js_strict_eq2` (la
        comparaison générale, 615 o, avec copie et libération des deux valeurs) :
        ≈ 200 cycles par élément ; `__divdi3` (division 64 bits en logiciel) 6,7 %,
        origine non trouvée (peut-être `Date.now()` de la boucle du banc) ;
      - `toFixed` : `js_dtoa` exact (`output_digits`, `mul_pow`, `mpb_shr_round`) ;
        recherche de la méthode sur une valeur simple 9 % ;
      - `push` + `shift` : surtout hors fonctions connues (fonctions de la ROM :
        `memmove`), `JS_GetPropertyInternal` 3,6 %.
      PISTE LOGIQUE (à discuter) : des chemins directs quand rien n'a été remplacé,
      gardés par l'époque des prototypes (idée 4, comme les « protectors » de V8) :
      `slice` / `map` / `filter`... d'un tableau ordinaire (forme `ctx->array_shape`,
      `Array.prototype` et `Array[Symbol.species]` intacts) -> tableau rapide alloué
      d'un coup et rempli directement ; `split` par une chaîne -> pas de recherche de
      `Symbol.split`, tableau fait d'un coup ; `indexOf` / `includes` d'une valeur
      entière, booléenne, nulle -> comparaison directe des valeurs. Gain estimé par
      opération 5 à 10× (à mesurer) ; sur un programme : selon l'usage.
      ACCORDÉ (utilisateur, 11/12, decisions.md « Direct paths of the built-in
      functions ») : pas d'époque pour ces chemins, mais le GEL de
      `Array.prototype.constructor`, `Array[Symbol.species]` et des `Symbol.split` /
      `replace` / `match` / `search` de `String.prototype` (TypeError si on les
      remplace) ; la vérification devient une comparaison de forme (tableau
      ordinaire = forme `ctx->array_shape`). Les sous-classes de `Array` restent
      permises (leur forme les envoie au chemin général). `indexOf` / `includes` /
      `lastIndexOf` d'un entier, booléen, `null`, `undefined` : comparaison directe,
      sans condition (un objet aussi : même référence). Reste à faire : le plan
      précis (liste des fonctions, tests).
      Usage dans NOTRE stdlib (compté le 11/12, 18 fichiers, ≈ 8 000 lignes) :
      `slice` / `map` / `filter` / `concat` / `flat` de TABLEAUX : aucun (les 14
      `slice` de `path.js` sont des `slice` de chaînes, sans `Symbol.species`) ;
      `split` 4, `indexOf` / `includes` / `lastIndexOf` 11, `sort` 2 : tous au
      démarrage ou rares (polices, rotation, ordre des LED, classes CSS, chemins,
      règles du thème). Fréquents : `push` (33 ; mise en page : 3 par enfant et par
      mise en page), `shift` (boîte aux lettres de `stdlib/tasks` à chaque message,
      échantillons de `stdlib/scroll`), `splice` (zones à redessiner, `ui/screen.js`).
      Les chemins directs servent donc surtout au code des UTILISATEURS (style JS
      courant : `map`, `filter`, `slice`, `split` partout), pas à notre stdlib.
- [ ] **Veille des corrections de QuickJS et de ses forks** (utilisateur, 07/12) : de
      temps en temps (tous les quelques mois, avant une release), selon
      `doc/upstream-watch.md` ; le journal des revues est à la fin de ce fichier.
      Revue du 07/12 faite (changements AA et AB, amont jusqu'au 28/11/2026, PrimJS
      jusqu'à #581) ; testée sur l'Open Nextion (reflashée, 23/23). Reste d'AB :
      reflasher les autres cartes à écran (la Tab5 n'a ni AA ni AB). Écartées « pour
      plus tard » : n° 11, 20, 24-29 de la liste du 07/12 (leurs intitulés n'ont pas été
      gardés).
- [ ] **jsbind, chemin d'un appel sans `thread_local`** (≈ 5 accès par appel, coûteux sur
      la Teensy), valeur empruntée pour les arguments `js::Value` ; mesuré,
      pas fait. Autres pistes vues sur `device/gpio` (`write` 2,6 µs
      contre 1,7 µs pour `toggle`) : conversion directe de l'argument, recherche de la
      méthode.
- [ ] **Placement du code chaud guidé par profil** : sur la Teensy, l'expérience ITCM
      (chemin async, `region_heap.cpp`, `memset`) est dans les sources, marquée, gardée
      pour l'instant (utilisateur) ; à décider. Même effet probable sur l'ESP32-S3 (cache
      de 16 Ko pour un `JS_CallInternal` de 25 Ko). known-bugs.md « Speed of the Teensy
      4.0 ».
      MESURÉ le 10/12 sur l'Open Nextion (demande de l'utilisateur : « l'ordre des
      opcodes ») : cache d'instructions de 32 Ko au lieu de 16 -> `uibench` `scroll`
      93,4 -> 59,0 ms / image (−37 %, partie JS −54 %), `text` 27,9 -> 15,9 (−43 %) ;
      coût 16 Ko de RAM interne. Le cache est LE goulot. Code des opcodes chauds petit
      mais éparpillé dans les 28,8 Ko de `JS_CallInternal` (3,5 Ko pour 76 % des
      instructions, 6,9 Ko pour 93 %). Le numéro d'un opcode ne compte pas (table de
      dispatch = données) : c'est l'emplacement du code. À décider : cache de 32 Ko sur
      les cartes à PSRAM, et / ou faire tenir le code chaud dans 16 Ko (cartes sans
      PSRAM) après un profil natif sur l'ESP32. Touche la décision du 16/11 (pas
      d'IRAM ni de réglage du cache pour l'instant).
      DÉCIDÉ (utilisateur, 10/12, decisions.md « Speed of the client board ») :
      - [x] cache d'instructions de 32 Ko sur les cartes ESP32 AVEC PSRAM : FAIT le
        11/12 (`CONFIG_ESP32S3_INSTRUCTION_CACHE_32KB` dans les `sdkconfig.board` de
        l'Open Nextion, de la YD et de la DevKitC) ; reste à voir ce qu'offrent
        l'ESP32 de la WT32-SC01 et les P4 ; les dossiers de build existants gardent
        leur `sdkconfig` : le supprimer pour reprendre le réglage ;
      - [ ] sans PSRAM (aqua, carte cliente) : 16 Ko gardés, le code chaud regroupé
        pour y tenir (piste E, profil natif de l'ESP32 en cours).
      PROFIL NATIF DE L'ESP32 fait le 10/12 (`native_profiler_esp32.cpp`, firmware
      `-DQJSX_NATIVE_PROFILER=ON`, `tools/profile/native-profile-esp32.js` ; Open
      Nextion, `uibench`, 30 000 échantillons à 1 kHz) : lignes de cache de 32 o
      réellement exécutées par la tâche JS : 80 % des échantillons dans 11,9 Ko
      (`scroll`) / 15,4 Ko (`text`), 90 % dans 17,0 / 23,6 Ko, 95 % dans 22,9 / 32,1 Ko :
      même parfaitement rangé, le code chaud dépasse 16 Ko. `JS_CallInternal` 42-49 %
      des échantillons, dont 11-14 % à l'entrée / sortie d'un appel ; création
      d'objets et propriétés (`JS_NewObjectFromShape`, `JS_DefineProperty`,
      `JS_CreateProperty`, `add_property`, formes, `free_gc_object`, malloc / free)
      ≈ 10 % ; itérateurs de `for...of` ≈ 4 % ; champs privés et `JS_CheckBrand` ≈ 3-4 % ;
      `js_call_c_function` 2,4 %, `Math.min/max` 1,8 % (`scroll`).
      `stdlib/ui` ALLÉGÉ le 10/12 (accord de l'utilisateur, E à G ; Open Nextion,
      `uibench`, ms / image `text` / `scroll`) : départ 27,7 / 92,5 ; E boucles à index
      au lieu de `for...of` 23,3 / 77,3 ; F comparaisons au lieu de `Math.min/max`
      22,6 / 75,2 ; G pas d'objet neuf par composant et par image (rectangles de
      `#paint` réutilisés, `intersectInto`, rappel du minuteur fait une fois)
      21,4 / 66,9 : −23 % / −28 % (partie JS −30 % / −42 %). Code chaud pas plus petit
      (moins de travail, pas moins de code). Règles écrites pour les programmes :
      manuel, guides/good-practices.md « Code that runs often ». `#x` gardés (voulus :
      pas d'écrasement par une classe dérivée, utilisateur). Restent :
      - H (le style principal) : le style est déjà gardé par composant ; reste le coût
        des appels `_isShown()` / `_clips()` / `_inFlow()` / `_style()` : à rediscuter ;
      - piste moteur (idée de l'utilisateur, `Math.clamp`) : l'interpréteur reconnaît
        un appel à `Math.min` / `Math.max` (et un `Math.clamp` à ajouter) et le calcule
        sans appel natif ; tous les programmes en profiteraient ;
      - PSRAM à 80 MHz au lieu de 40 (défaut) sur les ESP32-S3 à PSRAM octale :
        ESSAYÉ le 10/12 sur l'Open Nextion (`CONFIG_SPIRAM_SPEED_80M` dans le
        `sdkconfig` du dossier de build seulement ; démarrage « Speed: 80MHz »,
        réglage des délais fait, test de la PSRAM OK en 407 ms au lieu de 731) :
        `uibench` `text` 21,4 -> 19,8 ms / image, `scroll` 66,9 -> 63,1 (partie JS
        −10 %), aucune RAM prise. Témoin : le même firmware à 40 MHz, mesuré juste
        avant ; stabilité vue sur quelques minutes seulement. VALIDÉ (utilisateur,
        11/12, sans l'essai d'une nuit) et FAIT le 11/12 : `CONFIG_SPIRAM_SPEED_80M`
        dans le `sdkconfig.board` de l'Open Nextion, de la YD et de la DevKitC
        (le programme d'endurance `tools/bench/psram-soak` n'est plus utile). L'entrée / sortie d'un appel JS (11,5 % + 3,2 % de la boucle) est
        surtout de l'attente du cache de données (fonction appelée en PSRAM, bytecode
        en flash), pas du calcul : rien d'intéressant à réécrire dans le moteur ;
      - piste moteur : un chemin rapide pour `get_private_field` (champs `#`) :
        ÉCARTÉE (utilisateur, 10/12 : « pas assez intéressant » ; gain estimé 1,5 à
        3 % d'une image : seuls les deux appels C disparaissaient, pas la recherche).
- [ ] **ESP32 sans PSRAM, causes non prouvées** : chaînes +64 % avec le tas en région
      (blocs > 128 o servis par `RegionHeap`, en flash ; piste `RegionHeap` en IRAM :
      REPORTÉE, utilisateur : « plus tard ») ; fonctions créées en boucle deux fois plus
      lentes depuis le paquet en place. Essai possible : cache d'instructions de 32 Ko
      (coûte de la RAM). engine-changes.md Q.
- [ ] **Optimiseur de bytecode, suite** : constantes exportées remplacées dans les modules
      qui les importent (3 dans l'application cliente), opcodes fusionnés (après une
      mesure sur la carte : cache de 16 Ko). engine-changes.md R. (Booléens, `!`,
      comparaisons et entrées mortes du pool : FAITS le 08/12, changement AC.)
- [ ] **COMPLEXE : plus tard, voire jamais** (utilisateur, 08/12). Un global lu
      seulement dans du code mort (`console.log(...)` dans `if (false)`) garde sa variable
      de fermeture `JS_CLOSURE_GLOBAL` dans la fonction du module : environ 13 octets dans
      le paquet et un `JSVarRef` en RAM au chargement, une fois par global distinct. La
      retirer demande de savoir qu'aucune fonction du module ne s'en sert (à toute
      profondeur), puis de renuméroter TOUTES les variables de fermeture du module
      (imports et variables du module compris) et de corriger ces indices dans les
      fonctions déjà compilées : beaucoup de risque pour peu de gain. Même famille, aussi
      laissée : une fonction déclarée dans un bloc mort garde la description de sa
      variable de bloc (4 octets). engine-changes.md AC.
- [ ] **Pistes notées par Bellard (« XXX » de quickjs.c)** : `for (x of tableau)` sans
      itérateur, lecture de propriété sans chemin lent pour les tableaux, `loc(a) += expr`
      en `add_loc`, `fill` / `includes` / `slice` / `sort` spécialisés pour les tableaux
      rapides. Mesures : `bash tools/profile/profile.sh`, `tools/profile/workload.js`.
- [ ] **Tests du microbench plus lents que l'original** (mesuré le 10/12, 3 passes,
      `C:\temp\qjs-engine-test\bench-table.md` : total +1,4 % ; en novembre −4,2 %) :
      `bigint256_arith` +58 % (≈ 97 ns des deux côtés en novembre ; l'original fait
      maintenant 65), `array_hole_length_decr` +33 %, `bigint64_arith` +19 %,
      `regexp_*` +16 à +18 %, `string_to_float` / `string_to_int` +14 à +17 %,
      `empty_down_loop` +15 %, `prop_create` / `array_for_in` +12 %. Pas dû à AI (avant
      / après AI : ±3 %). Ancien tableau et pistes dans `doc/quickjs-split-perf.md`.
      Priorité (utilisateur, 10/12) : la lenteur des BigInt n'est pas grave, BigInt est
      peu utilisé sur les cartes.
      ENQUÊTE DU 10/12 (binaires et mesures dans `C:\temp\qjs-bisect`, `qjs-sub`,
      `qjs-engine-test-lto`) :
      - le banc est passé de gcc 13.1 (novembre) à gcc 16.2 : l'original (un seul
        fichier) y a gagné (`bigint256` 97 -> 65 ns, `regexp_ascii` 149 -> 121-136),
        pas nous ;
      - cause 1, **le changement P** (noms en mémoire morte) : son test « immortel ? »
        dans `JS_DupValue` / `JS_FreeValue`, fusionnées partout. Sans P (gcc 16, sans
        LTO) : `bigint256` 103 -> 64, `bigint64` 30 -> 25, `string_to_float` 90 -> 75,
        `string_to_int` 66 -> 56, total −1,3 % ; mais `string_build*` +11 à +14 %
        (P les accélère). Le coût vient de la TAILLE du code fusionné (décisions de
        gcc), pas du test exécuté. Essais sur des copies : D (sans le test, non
        utilisable : écrit dans la mémoire morte) = sans P ; E (test seulement pour
        les chaînes) : rien de gagné, binaire +180 Ko ; F (`JS_FreeValue` réduit à une
        comparaison, cas rares hors ligne) : total −0,3 %, BigInt −16 à −27 % mais
        `array_for_of` +46 %, `*_destruct` +12 à +15 %. **Décision (utilisateur,
        10/12) : P gardé tel quel** ; à rouvrir seulement si un programme réel sur une
        carte ralentit dans les BigInt ou les conversions ;
      - cause 2, **le découpage** (pas de fusion entre fichiers) : `regexp_*` ; LTO
        le corrige sur le PC (non essayé sur les cartes) ;
      - `slice` d'un tableau à trous (cœur de `array_hole_length_decr`, ×2) : il faut
        LTO ET pas de P pour retrouver l'original (mesuré avec gcc 13) ;
      - les conversions de chaînes : la proposition n° 1 de `dtoa` (FAITE le 10/12,
        changement moteur AJ)
        rattrape l'essentiel sans toucher à P.
- [ ] L'ordre des opcodes a-t-il une importance ? (numérotation de quickjs-opcode.h ;
      l'ajout de `OP_debugger` avant `nop` a décalé tous les opcodes courts).
- [ ] **Évaluer le gain à retirer BigInt** (utilisateur : « trop pour une board ») :
      taille du code (`builtins/bigint.c`, `core/bigint-arith.c`, chemins de
      l'interpréteur et des conversions), RAM, et ce qui casse (`BigUint64Array`,
      `getRandomValues` sur un tableau BigInt, littéraux `123n`) ; changement moteur à
      discuter avant de coder.

## Mémoire

- [ ] **Coût d'un module en RAM** (utilisateur, 09/12 : « c'est les boules pour sans
      PSRAM ») : `stdlib/ui` découpé en 7 parties coûte +8,3 Ko de tas JS sur l'Open
      Nextion (≈ 1,2 Ko par module, paquet +18 Ko ; `tools/bench/uibench`). Chercher
      d'où vient ce coût (enregistrement du module, tables d'imports / exports, liaisons,
      fonction du module) et le réduire. Piste de l'utilisateur : « simuler un seul gros
      source » (fusionner au build des modules en un seul). À discuter.
      MESURÉ le 09/12 sur l'Open Nextion (100 petites fonctions,
      tas par paliers de ~4 Ko d'où N = 100) : dans main.js 169 408 o, dans 1 module
      173 960 o, dans 100 modules 225 672 o : **≈ 520 o par module** et **≈ 40 o par
      nom importé**. Lu dans le moteur (estimation) : JSModuleDef ≈ 200 o (dont ≈ 90 o
      qui ne servent qu'au chargement : dfs, async, promise, cycle_root, eval_exception,
      meta), l'objet fonction du module et son JSFunctionBytecode, l'atome du nom, ses
      tableaux (entrées d'import, d'export, de modules requis), chaque petit bloc avec
      son en-tête d'allocation ; par nom importé : une entrée d'import, une d'export,
      une variable de fermeture.
      **Discussion du 10/12 (en cours, rien de codé)** : solutions comparées : attribut
      d'import `with { inline: "true" }` (idée du 09/12), déclaration dans le
      `qjsx.json` de la bibliothèque, alléger le moteur après le démarrage, tout le
      programme recollé au build ; « `stdlib/ui` en un seul fichier à la main » ÉCARTÉ
      par l'utilisateur. Choix de l'utilisateur : les parties ne sont plus importables
      (`stdlib/ui/component` refusé : accepté) ; forme du `qjsx.json` (variante b) :
      `"ui": ["src/ui.js", "src/ui/*.js"]` (le premier fichier est le module, l'ordre
      vient des imports) ; typages : tout déclaré dans le seul module `stdlib/ui`, les
      `.d.ts` des parties ne déclarent plus de module public. Non tranché : le débogueur
      montre le texte recollé (proposé) ou les fichiers d'origine ; refus du build
      proposés : nom en double, `import * as`, cycle entre parties.
      **Essai jetable du 10/12** (Open Nextion, firmware de mesure, `stdlib/ui` recollé
      à la main, 7 parties en 1 module, 16 noms, après `__gc()`) : mémoire réellement
      utilisée 105 973 -> 101 587 o (**−4,4 Ko**, pas 8) ; `jsHeap` (blocs de
      l'allocateur, ≈ 3 Ko chacun) 216 472 -> 216 712 o : le gain reste dans des blocs
      déjà pris. Les +8,3 Ko du 09/12 étaient lus en `jsHeap` (par paliers). Paquet
      735 782 -> 721 826 o.
      **Allègement du moteur FAIT le 10/12 (changement AK)** : tables des modules et
      promesse libérées une fois le paquet démarré : −3,1 Ko utilisés (−4 Ko de
      `jsHeap`) pour le même programme ; avec la fusion à la main en plus : −1,8 Ko de
      plus (−6,2 Ko en tout).
      **Fusion FAITE le 10/12** (`qjsx:glue`, `stdlib/ui` recollé par `mklib`, décision
      « Cost of a module ») : mesuré sur l'Open Nextion, mémoire utilisée une fois
      démarré 102 897 -> 99 860 o (−3,0 Ko ; 106 069 avant AK : −6,2 Ko en tout) ;
      `jsHeap` inchangé (212 608 o : la place libérée reste dans des blocs déjà pris) ;
      paquet 737 222 -> 729 093 o ; `uibench` scroll 96,4 ms/image. Sur aqua (sans
      PSRAM, AJ + AK, 10/12 au soir) : `jsHeap` 153 624 -> 146 416 o (−7,2 Ko, son
      allocateur prend de plus petits blocs). Restent : les
      champs de `JSModuleDef` qui ne servent qu'au chargement (≈ 80 o par module, ≈ 80
      endroits de `core/modules.c`), non faits ; une table vers les fichiers d'origine
      pour le débogueur (il montre le texte recollé), si l'utilisateur la veut.
- [ ] **Paquet exécuté en place, suite** : l'empreinte des noms vérifiée dès l'upload
      (aujourd'hui au lancement seulement), la RP2350. engine-changes.md S.
- [ ] **Chargement paresseux du bytecode des fonctions** (« delay-load », idée de
      l'utilisateur, accordée pour plus tard) : ≈ 150 o par fonction jamais appelée.
- [ ] **Pistes plus petites** : `length` / `name` des fonctions calculés (−5 à −7 Ko,
      risqué), lien de liste du ramasse-miettes (−12 Ko, lourd) ; noms des globales et
      modules de qjsx en mémoire morte, vérification automatique des fichiers générés par
      `tools/rom-atoms/generate.sh`.
- [ ] **Poches de RAM libres de la carte cliente** : un tas de 32 Ko (0x3fcf0000) et le tas
      RTC de 7,8 Ko, entièrement libres, que la région JS (un seul bloc) ne peut pas
      prendre.
- [ ] **Réserve de la région JS** (16 Ko) à régler : un paquet en RAM (`deploy --ram`,
      `qjsx debug`) de 44 Ko est impossible sur la carte cliente (plus grand bloc libre du
      firmware : 31 Ko).
- [ ] **GC au repos** : mesuré inutile pour l'application cliente (aucun cycle) ; à
      reconsidérer pour un programme qui fait des cycles.
- [ ] Compter / tracer les allocations de notre code dans `memory.cpp` (profilage).

## Débogueur et profileur

- [ ] **Points d'arrêt conditionnels, logpoints, compteurs de passages** (reportés par
      l'utilisateur) : compilés par le proxy, évalués sur le device sans aller-retour
      (architecture.md 3.6). Aujourd'hui refusés par le serveur CDP (non résolus dans VS
      Code).
- [ ] **Débuts d'instruction à la demande, par module** (accord de l'utilisateur) : la
      carte les demande quand un pas ou une pause tombe dans un module qui ne les a pas
      (événement + attente comme SCRIPT_LOADED ; drapeau par fonction testé en pas à pas) ;
      à décider après une mesure de la RAM des tables (1 bit par octet de bytecode) sur la
      carte cliente.
- [ ] Étape 4 du débogueur (`this`, aperçus d'objets, `--restart`) dans VS Code sur une
      carte : mesurer la vitesse des aperçus sur la liaison série (à vérifier : peut-être
      déjà fait).
- [ ] **Vue Profiler de VS Code** (CDP `Profiler`) sur la table de `qjsx profile`.
- [ ] Firmware de la carte cliente compilé avec `QJSX_PROFILER=ON` : repasser à OFF avant
      une livraison (à vérifier sur le firmware actuel).

## Outil, paquets et bibliothèques

- [ ] **Passe de style de `tools/bench/`** (utilisateur, 10/12 : « pas maintenant ») : les
      programmes de mesure venus de `temp/` (`uibench`, `closure-bench`, `mem-ui`,
      `mem-empty`, `twinshot.js`) ont l'en-tête du projet mais sont restés des
      brouillons (fonctions fléchées sur une ligne, commentaires...).
- [ ] **Charge CPU affichée en haut de l'écran** (utilisateur, 10/12) : une ligne en
      haut de l'écran de la carte qui montre la charge CPU, activée par une option de
      qjsx. Rien de conçu (quelle option, où, quelles valeurs) : à discuter.
- [ ] **`qjsx flash` : une barre de progression** (utilisateur, 10/12) : aujourd'hui une
      ligne tous les 10 % d'un fichier de plus de 256 Ko (`flashers/esp32.js`,
      `PROGRESS_STEP`) ; une barre sur une seule ligne, qui avance sur place (`\r`), quand
      la sortie est un terminal.
- [ ] **Modules natifs chargeables** (utilisateur, 07/12 ; discuté, rien de fait, à
      concevoir avant tout code). Idée : le firmware de base ne contient rien de l'écran ;
      quand un programme en a besoin, on ajoute le code C (pilote, `sys/draw`...).
      - **Buts (tous, utilisateur)** : moins de firmwares à construire et livrer (un par
        puce + des modules par écran / carte, au lieu d'un par carte), de la flash et de
        la RAM gagnées sur les cartes qui n'en ont pas besoin, et des modules C écrits
        par les utilisateurs.
      - **Les pilotes d'écran sont chargeables aussi** (utilisateur), interruptions
        comprises (voir le stub plus bas).
      - **Ce qui existe déjà** : le manifeste liste `natives`, l'agent annonce les siens
        dans HELLO, `qjsx deploy` refuse un programme qui en demande un absent. À la place :
        `deploy` envoie le module manquant dans une partition « natifs », la carte la
        projette en mémoire d'instructions (`esp_partition_mmap(..., MMAP_INST)` ; flash
        XIP sur RP2350 / Teensy) et appelle sa fonction d'initialisation, qui enregistre
        le module comme le fait le firmware aujourd'hui.
      - **Liaison** : sur le PC, à l'adresse fixe où la zone sera projetée (GCC Xtensa ne
        fait pas de code indépendant de sa position). Deux façons d'appeler le firmware :
        contre les symboles du firmware exact (modules de qjsx livrés avec chaque firmware
        de la release, même commit ; `deploy` vérifie qu'ils correspondent, comme
        BC_VERSION), ou par une table de fonctions versionnée passée au module (nécessaire
        pour les modules des utilisateurs, qui ne doivent pas être refaits à chaque
        firmware). Un binaire par famille : Xtensa (ESP32, S3), RISC-V (P4, C6), ARM
        (RP2350, Teensy). Le composant `elf_loader` d'Espressif reloge sur la carte, mais en
        RAM : à regarder.
      - **Interruptions** : du code en flash peut servir d'interruption s'il n'est pas
        déclaré IRAM, mais il est retenu pendant toute écriture en flash (`deploy`,
        fichiers de `/data`, zone des natifs). Acceptable pour le tactile, les GPIO, un SPI
        qui attend ; PAS pour le DSI des P4 (le DMA vidéo est relancé dans l'interruption
        de fin d'image : la vidéo décroche). Idée de l'utilisateur : un **stub
        d'interruptions** en IRAM dans le firmware de base, des gestionnaires génériques
        pilotés par des données que le module remplit (donner un sémaphore / réveiller une
        tâche, poster un événement, écrire une broche, relancer un canal DMA avec une liste
        de descripteurs : une variante par famille de DMA) ; la logique reste dans une
        tâche du module. SRAM / ITCM pour le stub sur RP2350 / Teensy.
      - **À régler** : les pilotes d'ESP-IDF embarqués dans un module (`esp_lcd`,
        `spi_master`) enregistrent leurs propres gestionnaires : les compiler sans
        « ISR IRAM-safe » et faire passer les seuls critiques par le stub, ou écrire nos
        pilotes au niveau du hal ; constructeurs statiques et allocations par le firmware ;
        aucune protection (un bug plante la puce) ; débogage (GDB avec les symboles à la
        bonne adresse) ; un compilateur par cible sur le PC pour les modules des
        utilisateurs (qjsx n'en demande aucun aujourd'hui).
      - **Variante à étudier** : WebAssembly compilé d'avance (WAMR AOT) : un module isolé
        (un bug ne plante pas la puce), le même source pour toutes les puces, vitesse
        proche du natif ; dépendance à examiner (licence, taille, interruptions).
      - **Rappel de mesure** (07/12, jauge sur l'Open Nextion) : 83 ms par image dont 42 de
        `show()` (déjà en C) ; le fil SPI à 40 MHz est un plancher (~27 ms pour 68 000
        pixels) : passer la bibliothèque ui en C gagnerait au mieux ~40 ms par image.

- [ ] **FILE_LIST paginé** : un dossier de beaucoup de fichiers dépasse un message de
      8 Ko (« answer too large »).
- [ ] **`.d.ts` des bibliothèques** (`.qjslib`).
- [ ] `qjsx run script.js` ne connaît que `stdlib` : un script qui importe une autre
      bibliothèque doit être construit.
- [ ] **Imports depuis git, comme Deno** (utilisateur, 05/12) : un import par une URL
      spéciale (dépôt git) ; l'outil regarde d'abord dans un cache, sinon télécharge, et
      ajoute la bibliothèque comme un `.qjslib`. À concevoir (forme de l'URL, version
      figée, emplacement du cache, fichier de verrouillage, intégrité, hors ligne).
- [ ] **Accepter TypeScript** (utilisateur) : qui retire les types (transpileur embarqué ou
      outil externe), positions du débogueur (source maps ou lignes du `.ts`), `.d.ts`,
      vérification des types ; aucun téléchargement sans accord. À concevoir.
- [ ] **Releases, suite** (détail dans `CLAUDE.md` « Releases and flashing from the
      tool » ; 0.3.0 et 0.3.1 publiées par la CI) :
  - [ ] `serial.setBaudRate()` pas essayé sur un UART ;
  - [ ] `qjsx flash` pas encore essayé sur la Tab5 ;
  - [ ] idée de l'utilisateur : une option pour appeler esptool à la place (l'outil ne
        sait pas lancer un autre programme aujourd'hui : à discuter) ;
  - [ ] `THIRD-PARTY-NOTICES.md` : deux mentions écrites de mémoire, faute de pouvoir
        lire les fichiers d'origine hors du projet (runtime MinGW avec gdtoa, tables
        Unicode de QuickJS) : à relire avant la release publique ;
  - [ ] **UCRT64 sur la machine de développement** : la CI construit maintenant l'outil
        Windows avec `mingw-w64-ucrt-x86_64-gcc` (MSYS2 a déprécié MINGW64), donc le
        binaire livré se lie à `ucrtbase.dll` alors que celui construit ici se lie encore
        à `msvcrt.dll` : ce n'est plus le même exécutable qu'on éprouve au jour le jour.
        À faire : installer la chaîne UCRT64 (paquet `mingw-w64-ucrt-x86_64-gcc` de
        MSYS2), repasser la suite complète, et surveiller ce que ces deux bibliothèques
        font différemment (affichage des nombres, locales, dates) ;
  - [ ] icônes de la page du jumeau : Font Awesome **Pro** venait de x4js. Remplacées par
        les Material Symbols de Google (Apache-2.0) : jeu prêt (hors git ; 17
        fichiers, 13 entrées de `icons.ts`), l'utilisateur les intègre
        dans x4js et republie. ENSUITE : `npm install` du nouveau x4js, page reconstruite,
        section Font Awesome du fichier des mentions remplacée, ligne du changelog ;
  - [ ] `ports/esp32/dependencies.lock` est réécrit par chaque build ESP32 et bloque
        `tools/release.sh` : ne plus le suivre dans git ? (à décider) ;
  - [ ] **outil Linux Arm : figer son compilateur comme celui de Windows**. La CI prend
        `g++-arm-linux-gnueabihf` d'Ubuntu (gcc 13 ou 14), la machine de développement la
        chaîne Arm GNU 15.2.Rel1 (`arm-none-linux-gnueabihf`) : le binaire livré n'est pas
        celui qu'on éprouve. Remède : faire télécharger à la CI la chaîne Arm GNU pour
        Linux x86_64, version figée, comme l'archive gcc du côté Windows ;
  - [ ] ensuite : flasher UF2 (RP2350), puis PJRC (HID, natif).
- [ ] **CI/CD** (pour la release publique annoncée) : GitHub Actions sur un tag ; `qjsx`
      pour Linux x64 et macOS (jamais construits : portage à prévoir),
      `tests/run-tests.sh`, firmwares par carte (image ESP-IDF officielle) ; signature de
      l'exécutable ; manuel en ligne.
- [ ] **Linux et macOS** : rien n'est compilé (branches POSIX des correctifs,
      `host/platform/executable_path.cpp`, permissions des programmes du PC).
- [ ] **Éditeur Monaco pour les devices** (utilisateur) : à préciser ; x4js a un composant
      `MonacoEditor` (`x4js/monaco`).
- [ ] **Livetrace des ports** (utilisateur) : à préciser.

## Ports

- [ ] **Modèle de création d'une carte** (utilisateur, 19/11) : à préciser avec lui.
      Aujourd'hui, ajouter une carte ESP32 demande d'écrire à la main, en copiant une
      carte voisine : `ports/esp32/boards/<carte>/sdkconfig.board` (puce, taille et mode
      de la flash, PSRAM, console, fréquence), `board_config.h` (nom, pile de la tâche
      JS, valeurs propres à la carte), parfois `board.cmake` (ce que le firmware ajoute :
      écran, sources de pilotes) et `board_screen.cpp` ; puis, pour le jumeau,
      `boards/<carte>.json` (natifs offerts, broches, parts) ; et la ligne du tableau des
      cartes dans la documentation. À décider : une commande (`qjsx newboard <nom>` ?) ou
      un dossier modèle commenté ; ce qui est demandé à l'utilisateur et ce qui est
      deviné ; si le JSON du jumeau est produit en même temps.

### ESP32

- [ ] Liaisons suivantes : USB natif (Serial/JTAG), TCP sur WiFi (identifiants, jeton,
      NVS) ; journaux d'ESP-IDF en messages `Log` quand la session n'est pas sur UART0
      (`esp_log_set_vprintf`).
- [ ] SHA-256 matériel (accord de l'utilisateur, à faire avec chaque port) : garder
      `crypto::Sha256` (common/runtime/sha256.h), implémentation séparée : mbedTLS sur
      l'ESP32-S3, `pico_sha256` sur la RP2350, logicielle sur l'hôte. Pas urgent.
- [ ] ESP32-S3-DevKitC-1 N8R8 : pas de JSON de jumeau.
- [ ] Waveshare ESP32-P4-Module-DEV-KIT + 7-DSI-TOUCH-A (19/11, COM32) : firmware, écran
      et tactile faits (`doc/architecture.md` 5.5). Restent : une image fantôme vue UNE fois
      à travers la démo, non reproduite (ni reste en mémoire, ni rémanence : gris propre
      après une mire de 5 min), cause inconnue ; la page entière qu'on voit se dessiner
      (~0,3 s) : deux images en mémoire refusées (trop gourmand), reste le rendu plus
      rapide (rotation par le PPA) ; effacer la mémoire d'écran quand un programme ouvre l'écran
      (proposé, pas décidé) ; une option de `Display` pour un rétroéclairage par I2C ?
      radio, audio, Ethernet, SD, jumeau.

### RP2350 (Olimex PICO2-XXL)

- [ ] `device/board`, `/data` (LittleFS), `board::memoryStatus()` (renvoie false), tas sans
      PSRAM (allocateur par défaut de QuickJS, non mesuré), stock d'états X à couper
      (carte avec PSRAM), paquet exécuté en place.
- [ ] Vitesse : l'horloge (200 MHz ?) ; known-bugs.md « RP2350 port ».
- [ ] L'outil doit rouvrir le port USB après un reset de la puce (`device reset`,
      `monitor`, session de debug) ; known-bugs.md.
- [ ] `device/gpio` : `onChange` / `waitFor` pas essayés ; puis `device/rmt` sur PIO,
      `pwm`, `i2c`, `serial`, `adc`.

### Teensy 4.0

- [ ] `/data` (LittleFS : cœur littlefs à télécharger, ou la copie du composant
      ESP-IDF) ; `device/pwm` pas vérifié à l'oscilloscope.

### Cartes sous Linux (STM32MP157-DK2, Raspberry Pi 4 B)

- [ ] Souris en `--touch` et curseur DRM : jamais essayés (pas de souris sur la DK2) ; à
      essayer sur le Pi.
- [ ] Raspberry Pi 4 B (Raspberry Pi OS 64 bits avec bureau, utilisateur `eco`, clé SSH
      hors git) : vérifier que le binaire `linux-arm` (ARMv7 statique) tourne sur
      son noyau 64 bits ; `ls /dev/dri` (l'affichage est sans doute `card1`) ; souris par
      `/dev/input/by-id/*-event-mouse` ; arrêter le bureau avant l'agent ; démo
      d'interface en rotation 0 ; moniteur HDMI avec `--screen-size 800x480` en attendant
      la nappe de l'écran 7" (sa taille à confirmer par l'étiquette).
- [ ] Production : l'agent lancé au démarrage (service systemd à la place du bureau) ; le
      port TCP de l'agent (jeton, écoute locale, ou pas d'agent : `--screen` / `--touch`
      n'existent que pour `qjsx agent`) ; confinement des fichiers ; à discuter.
- [ ] Rétroéclairage par Linux ; adresse fixe de la carte ; GPIO / I2C / SPI de la carte
      sous Linux ; build 64 bits.
- [ ] Mesures de vitesse de la DK2 : pas notées dans la doc.

### WeAct Studio STM32H743 (utilisateur, après la RP2350)

- [ ] Mis de côté le 18/11 (on reprendra après la STM32MP157-DK2) : proposition et faits de
      la carte (H743VIT6) dans `doc/port-stm32h743-proposal.md`. Décidé : Cube, USB CDC,
      DFU, paquets dans la QSPI, ordre de la Teensy. Restent : TinyUSB, outil de flash,
      400 / 480 MHz, la liste des téléchargements.
- [ ] **microSD** (H743, PICO2-XXL) : `sys/fs` sur FatFS (`/sd`), confinement étendu aux
      points de montage (FatFS : vérifier CVE-2026-6685 / -6688 à ce moment-là).

## Modules matériels et bibliothèque standard

- [ ] **Framework d'interface** (utilisateur, 05/12 ; v1 ÉCRITE le 07/12, voir
      `doc/architecture.md` 5.4 « stdlib/ui » ; reste : mesurer le tas JS sur une carte
      sans PSRAM, saisie de texte, retour à la ligne des `Label`, grille) : boutons, cases à cocher, listes,
      panneaux, etc., sur `stdlib/display` + `stdlib/touch` (et `stdlib/scroll`).
      Besoin discuté le 07/12 (rien de conçu en détail, rien d'écrit) :
      - pour tous les utilisateurs de qjsx (doc dans le manuel), interface générique ;
        carte de référence : l'Open Nextion 3.5 (SPI, 320 x 480) ;
      - en JS, INSPIRÉ du modèle de LVGL (la technique, pas son code ni ses noms ; LVGL
        embarqué en C écarté) ; noms dans l'esprit de x4js (`Component`, `VBox` /
        `HBox`, options en objet) ; arbre de composants qui persistent, construit par
        code ;
      - le framework possède le `Touch` : composant sous le doigt à l'appui, qui reçoit
        les mouvements jusqu'au lever ; un conteneur qui défile le prend au-delà du
        seuil sauf si le composant l'a saisi (règle `grab` de `ScrollView`) ;
      - redessin des seules zones changées : zones sales réunies en quelques
        rectangles, `setClip` + redessin des composants touchés + `show()` par
        rectangle ; une zone arrivée pendant un envoi attend l'image suivante ;
      - RÈGLE (utilisateur, 07/12) : « mapper le web le plus possible » ; React Native
        comme référence quand le web ne suffit pas (ses idées, pas son code) ;
      - disposition : flexbox partout (colonne par défaut, comme React Native) +
        `position: "absolute"` ; grille plus tard ; réglable dans le style (comme
        LVGL) ;
      - styles en OBJETS JS : propriétés attachées avec un sélecteur partie | état,
        empilables (le dernier l'emporte), surcharge locale, police et couleur du texte
        héritées du parent, thème par défaut ; résolus aux changements d'état, jamais à
        chaque image. Mini-CSS converti par `qjsx build` : remis à plus tard (à
        reconsidérer après une vraie interface écrite en JS) ;
      - première version : `Label`, `Button`, `Switch`, `Checkbox`, `Slider`, `List`
        (qui défile), `Image`, `VBox` / `HBox`, navigation entre pages ; saisie de texte
        (champ + clavier virtuel) plus tard ;
      - polices : le thème n'en fournit pas, le PROGRAMME donne les siennes ;
      - icônes du framework (coche, flèches...) par une police d'icônes, dessinées avec
        `text()` ; rails et poignées (`Switch`, `Slider`) par les primitives ; licence de
        la police d'icônes à vérifier (MIT / Apache / OFL, pas CC BY), téléchargement
        avec l'accord de l'utilisateur. Une petite police d'icônes À PART, fournie par
        le framework (une par taille, ~1-2 Ko chacune), pas fusionnée dans les polices
        de texte (le programme donne les siennes) ;
      - police d'icônes : Phosphor 2.1.2 graisse BOLD (MIT, « Copyright (c) 2020-2021
        Phosphor Icons ») TÉLÉCHARGÉE le 07/12 avec l'accord de l'utilisateur :
        archive npm `@phosphor-icons/web` 2.1.2 (sha512 vérifié contre le registre),
        seuls `tools/fonts/phosphor/Phosphor-Bold.ttf` (sha256 10a0a1cb...) et
        `LICENSE.txt` gardés ; codes : check e182, caret up / down / left / right
        e13c / e136 / e138 / e13a, x e4f6, plus e3d4, minus e32a, list (menu) e2f0,
        arrow-left (retour) e058 ; ces 10 icônes, 4 bits, sans compression :
        744 octets en 16 px, 1412 en 24 px ; icônes en 16 et 24 px (les tailles d'Inter de
        stdlib), le thème prend la plus proche de la police du rôle, un programme peut
        fournir le même jeu à une autre taille (mêmes codes ; le guide donne la
        commande `lv_font_conv`) ; version 1 : coche, chevrons (4 sens), fermer, plus,
        moins, menu, retour. Mentions des tiers : le manuel doit dire que les polices
        de stdlib (Inter OFL, Phosphor MIT) demandent leur notice dans ce que
        l'utilisateur livre (rien n'est dit aujourd'hui pour Inter) ;
      - un objet `Ui({ display, touch, theme })` possède l'écran, le tactile et le thème
        (le thème reçoit les polices du programme par rôles : `normal`, `title`...) ;
        une image seulement quand quelque chose a changé, plafonnée (~30 / s) ; une
        animation demande ses images ; au repos rien ne tourne ;
      - navigation : pile `ui.push(page)` / `ui.pop()`, `ui.show(page)` remplace tout ;
        onglets = un composant `Tabs` ; pas de transition animée en version 1 ;
      - `push(page)` garde la page et son état, `push(() => makePage())` la recrée à
        chaque ouverture et la libère à la fermeture (estimation : 5-10 Ko par page de
        30 composants sur 32 bits, non mesuré) ;
      - API, 1re partie (07/12, noms du web) : module `stdlib/ui` ; `Component`
        (options `kind` (variante), `style` (style local), `disabled`, événements ;
        `box`, `add`, `remove`, `invalidate`, `addStyle(style, { part, state })` ;
        sous-classe : `draw(ctx)`, `onPointerDown / onPointerMove / onPointerUp(e)`) ;
        propriétés de style en camelCase du CSS : `width` / `height` (pixels, `"50%"`
        en v1, sinon le contenu), `flex: n` (sens CSS : part au prorata EN PARTANT DE
        ZÉRO ; remplace `grow` ; pas de shrink en v1), `flexDirection` (`column` par
        défaut), `flexWrap`, `justifyContent` (`flex-start` / `center` / `flex-end` /
        `space-between`), `alignItems`, `alignSelf`, `gap`, `padding`, `position:
        "absolute"` + `left` / `top` / `right` / `bottom`, `overflowX` / `overflowY:
        "scroll"`, `display: "none"`, `backgroundColor`, `borderColor`, `borderWidth`,
        `borderRadius`, `color` (texte ET icônes, hérité), `font` (rôle du thème : nos
        polices sont des fichiers à une taille), `touchAction: "none"` (garde le doigt
        contre le défilement, comme un curseur du web) ; états `active`, `checked`,
        `disabled` (pas de focus) ; priorité : un style à état l'emporte, sinon le
        dernier ajouté ; pas de cascade de sélecteurs (seuls `color` et `font`
        s'héritent) ; pas de transparence ; événements `onClick`, `onInput`,
        `onChange` donnés SEULEMENT en options à la création (comme les props de
        React ; pas de méthode pour les changer : l'utilisateur n'en voit pas le
        besoin) ; cycle : invalidate -> image (maxFps 30) -> disposition -> zones
        sales fusionnées -> setClip + dessin + `await show(rect)` ; un composant
        `Canvas({ draw(ctx) })` en v1 (dessine avec notre `Display`, pas l'API 2D du
        web) ;
      - COÛT NUL sans import (firmware sans JS, module copié seulement s'il est
        importé) ; pour que l'élagage des déclarations marche, le thème décrit ses
        styles PAR NOM de composant et chaque classe prend les siens à sa création
        (importer le thème ne doit pas tirer toutes les classes) ;
      - API, 2e partie (07/12) : `Label` (une ligne en v1, retour à la ligne plus
        tard), `Button` (text / icon / onClick), `Switch` et `Checkbox` portent leur
        `text` (toute la ligne réagit), `Slider` (min / max / value / step, `onInput`
        pendant le glissement, `onChange` au lever du doigt, comme le web ; parties
        `track` / `progress` / `thumb`, les mêmes pour `Switch`), `Image`, `VBox` /
        `HBox` (conteneurs flex en colonne / ligne), `List` = lignes DESSINÉES depuis
        les données (`items`, `drawItem` ; des contrôles dans une ligne : une `VBox`
        avec `overflowY: "scroll"` et de vrais composants), `Tabs` (content =
        composant ou fonction), `Canvas`, une barre de titre `AppBar` en v1 (nom de
        l'utilisateur ; `title` à gauche, flèche de retour AUTOMATIQUE quand la page a
        été ouverte par `push` par-dessus une autre, qui appelle `ui.pop()`, `onBack`
        en option la remplace, `actions` = boutons à droite ; un composant placé par
        la page, pas ajouté par `Ui`) ; `draw(ctx)` reçoit display (déjà découpé), box,
        `style(part)`, `icon(name, x, y, color)` ;
      - THÈME (07/12) : `kind` -> `className` (comme `class` en HTML) ; styles écrits
        avec de petits SÉLECTEURS CSS en clés d'objet : `Type`, `.classe`, `:état`,
        `::partie` (`"Button.secondary:active"`, `"Slider::thumb"`), lus une fois à la
        création du thème, sans cascade ni combinateurs ; même syntaxe pour
        `addStyle({...}, ":active")` (le mini-CSS reporté ne serait plus qu'un fichier
        `.css` des mêmes clés) ; `defaultTheme({ fonts, colors, dark })`, SOMBRE par
        défaut ; rôles de couleur `primary`, `onPrimary`, `background`, `surface`,
        `onSurface`, `outline`, `muted` ; `:active` calculé (assombri de 20 % en clair,
        éclairci en sombre) ; rôles de police `normal` (obligatoire), `title`, `small`
        (absent = `normal`) ; cible tactile 44 px minimum (boutons, lignes, onglets ;
        barre de titre 48), marges 8-12, rayons 8 ; aspect : Button fond primary
        (`.secondary` = contour), Switch rail 40 x 24 + pastille 18 qui glisse,
        Checkbox 22 px contour 2 / rempli + coche, Slider rail 4 + pastille 20 (zone
        44), List lignes 44 + séparateur outline + detail muted à droite + chevron en
        option, Tabs barre surface 44 + onglet choisi primary souligné 3 px, barre de
        titre surface + police title + retour à gauche, barre de défilement 3 px muted
        pendant le mouvement ; classe de bouton `.text` (sans fond, pour les `actions`
        de l'`AppBar`) ;
      - `Ui` : `maxFps` 30 par défaut ; zones sales : deux zones qui se chevauchent ou
        dont la réunion n'est guère plus grande que leurs surfaces fusionnent, au plus
        4 par image (au-delà, les plus proches fusionnent) ; `pop()` sur la dernière
        page ne fait rien et renvoie `false` ; `close()` rend le `onChange` du `Touch`
        et libère les polices (Display et Touch restent au programme) ; un seul `Ui`
        par écran.
      - `Canvas` pour dessiner (utilisateur, 07/12 : « genre chart / oscillo ») : une
        courbe de N points = N `line()` dans la liste du `Display` ; une commande native
        « polyligne » de `sys/draw` serait plus légère (à proposer ; firmware à
        reflasher) ;
      - Conception terminée le 07/12 ; à reporter dans `doc/architecture.md` à la
        réalisation. Pas encore décidé : l'ordre de réalisation, les tests (le jumeau
        de l'Open Nextion existe : `boards/open-nextion-35.json`, écran st7796 + tactile
        ft6336 à 0x15 sans interruption), la démo, le guide du manuel.
- [ ] **Défilement (scrolling) à l'écran** (utilisateur, 19/11, redemandé le 05/12) :
      conçu le 05/12 (`stdlib/scroll`, `ScrollView` ; `Display.setOrigin` / `setClip`,
      commande de découpage de `sys/draw`). Plus tard : l'élan au lever du doigt (prévu
      dans la conception), le défilement MATÉRIEL du ST7796 comme accélération
      automatique quand le cas s'y prête (axe natif, zone sur toute la largeur).
- [ ] **Rétroéclairage par I2C dans `Display`** (Waveshare P4) : aujourd'hui le programme
      écrit lui-même le registre 0x96 du circuit 0x45 ; le firmware garde la lumière
      éteinte pendant l'init de l'écran et l'allume à la fin. Allumer la lumière au premier
      `show()` plutôt qu'à l'ouverture : REFUSÉ par l'utilisateur (19/11).
- [ ] Les ~70 µs de plus par `show()` attendu depuis le réveil « tous les fils » de
      `platform::Signal` (ESP32-P4, 19/11) : non expliqués.
- [ ] Un test de la suite qui rejoue « transfert I2C en file puis appel synchrone » (le
      blocage corrigé le 19/11).

- [ ] **Temps depuis le démarrage de la carte** (utilisateur : pas forcément accessible au
      JS, mais l'info quelque part) : une clé de plus dans la réponse INFO de l'agent,
      affichée par `qjsx device info` (ms depuis le démarrage de la puce,
      `platform::monotonicMs()` de chaque port ; jumeau / agent de bureau : depuis le
      dernier RESET) ; peut-être aussi la cause du dernier redémarrage (`esp_reset_reason`
      : alimentation, chien de garde, panique, restart()). Un `uptime()` dans
      `device/board` : en option, plus tard.
- [ ] **À essayer sur une carte** : `device/adc` (un potentiomètre sur GPIO1-10),
      `device/i2c` avec un vrai composant, `device/serial` sur un UART (rien de câblé pour
      l'instant, utilisateur), `gpio.waitFor` (known-bugs.md « To verify »).
- [ ] `device/pwm` : fondu, `stdlib/servo` (plus tard).
- [ ] Lecture série avec délai (`readLine` en promesse), en JS dans la stdlib (trames d'un
      lecteur RFID).
- [ ] `stdlib/tasks` : une option pour qu'une erreur n'arrête pas la boucle d'une tâche
      (aujourd'hui try / catch à la main).
- [ ] I2C hors du natif : helpers de registres (`readWord`...), pilote d'un switch
      PCA9548A, pilotes de cartes en JS ; pas de mode esclave ni d'adresse 10 bits pour
      l'instant.
- [ ] Question ouverte : firmware générique par carte ou par projet (modules activés par
      option, `--gc-sections`) ?

## Carte cliente

- [ ] **Relais USB pour le jumeau** (utilisateur : la tablette ne parle qu'en USB, son
      logiciel est trop gros pour un script) : un ESP32-S3 en « dongle » (USB natif vers la
      tablette, port COM vers le PC), petit firmware C dédié (pas qjsx) : descripteurs
      demandés par le programme, octets et DTR / RTS en trames `0x00 | COBS(...) | 0x00` ;
      côté jumeau `qjsx agent --board ... --usb-relay COM11`, un second hal USB.
- [ ] PLUS TARD (utilisateur) : WiFi et serveur TCP sur la carte (mode debug du firmware C
      d'origine) ; mise à jour du programme par la tablette (une API JS qui reçoit et
      installe un `.qjspkg`, signature à décider).
- [ ] Respiration de la LED (≈ 9 % du fil JS) et scrutation RFID (≈ 15 %) : utilisateur,
      on n'y touche pas pour l'instant.

## Jumeau numérique

- [ ] **Redessiner l'interface du jumeau** (utilisateur, 10/12) : la page du jumeau
      (`host/twin/ui/`), à discuter (ce qui ne va pas, ce qu'on veut) avant tout dessin.
- [ ] **Déclencher une panne de device depuis le jumeau** (utilisateur, 09/12) : pour voir
      comment le programme réagit. À préciser (quelles pannes : composant qui ne répond
      plus, erreur de bus I2C / SPI, capteur à une valeur folle, redémarrage, mémoire
      pleine... ; depuis la page ou par commande).
- [ ] D'autres pièces : écran SSD1306 (`PixelDisplay`), composant « flash » (utilisateur :
      quel composant, quel bus, à préciser) ; SPI et UART joués par des modèles ;
      `pin.pwm` pour les modèles.
- [ ] Analyseur : mode Auto, holdoff et position du déclenchement réglables, décodeurs
      dans la page.
- [ ] **Simuler la vitesse de la carte** (utilisateur) : un réglage pour que le programme
      tourne à peu près à la vitesse de la vraie carte (ralentir l'interpréteur, budget
      d'instructions par tranche de temps...) ; à concevoir.
- [ ] **Scénarios de test** (REPORTÉS, utilisateur) : un fichier JS du projet ; une
      commande démarre le jumeau, déploie en RAM, lance le programme et le scénario
      (`board.part(id)`, `board.output.waitFor(regex, { timeout })`, `board.waitFor(fn)`,
      `press({ ms })`, fautes `fail("nack")`). Où il tourne : (a) dans le runtime du
      jumeau (sans navigateur, code de sortie pour la CI) ; (b) dans la page ; (c) même API
      des deux côtés. Recommandé : (a) avec une API asynchrone.
- [ ] **Signaux** (grandeurs qui évoluent : température du BME280...) : REPORTÉS
      (utilisateur). Idée de l'utilisateur : un script « environnement » du projet chargé
      par la page (`meteo.set({ temperature })`), débogable dans les devtools ; une page
      doit être ouverte, un seul onglet pilote. Mini-langage JSON (`sine`, `ramp`) REJETÉ.
- [ ] **Le jumeau dans VS Code** (utilisateur) : la page dans VS Code au lieu d'un
      navigateur ; à concevoir. Déboguer les modèles dans VS Code : plus tard.
- [ ] D'autres cartes (PICO2-XXL, DevKitC...) ; **assistant de conception d'une carte**
      (utilisateur) qui fabrique `boards/<carte>.json` (broches, UART, ADC, PWM, natifs,
      pièces) ; à préciser.
- [ ] **Tas JS dans la page du jumeau** (idée de l'utilisateur) : aujourd'hui seulement
      `qjsx device info` ; peut-être une taille de message dans le JSON de la carte (8 Ko
      pour le jumeau d'une carte sans PSRAM).
- [ ] En attente de l'utilisateur : appliquer le menu réglages aux lignes TCP des
      fonctions USB.
- [ ] `twin.state` renvoyé à chaque tour d'une boucle de `toggle()` (127 Ko/s) :
      à améliorer si l'utilisateur le veut.
- [ ] UART du jumeau sur un vrai port série du PC : à essayer avec un adaptateur
      USB-série, TX relié à RX.
- [ ] Couleur d'une LED : à affiner plus tard par une table (utilisateur).
- [ ] **Le jumeau en option, version pro payante** (utilisateur) : licence, activation, ce
      qui reste dans la version libre ; à concevoir.

### Défauts x4js relevés (pour l'utilisateur : x4js est en lecture seule pour nous)

- [ ] `.x4canvas` sans `position: relative` ; `CanvasProps` non documenté.
- [ ] Un sous-menu qui ne tient pas à droite ne s'ouvre pas à gauche (`Popup.displayAt`).
- [ ] `DockingView` : la bande de droite ne rétrécit pas avec la fenêtre et écrase le
      milieu (la borne « place − MIN_AREA » du séparateur n'est pas appliquée au
      redimensionnement de la fenêtre).
- [ ] Pas d'outil de téléchargement (à mettre à côté de `MessageBox`).
- [ ] La copie de glisser du dragManager déborde (`position: fixed`).
- [ ] `Switch` n'a ni événement `change` ni `getCheck()` (une `Checkbox` bouton à la
      place).
- [ ] À VÉRIFIER : `dispatchEvent` (`core_dom.ts`) semble distribuer deux fois un
      événement qui remonte quand un ancêtre a un gestionnaire du même type (seul
      `preventDefault` l'évite).

## Manuel et documentation

- [ ] **Vérifier les images et les schémas de la doc** (utilisateur, 10/12) : qu'ils
      montrent ce qui existe aujourd'hui (manuel `doc/jsmanual/`, README, `doc/`).
- [ ] **Publier le manuel** (`doc/jsmanual/`, GitHub Pages, avec la CI).
- [ ] **`npm audit` du site** : 4 vulnérabilités « moderate » (minimatch,
      GHSA-g3hv-75wg-m249, tirée par TypeDoc ; outil de construction seulement) ; le
      correctif de npm rétrograde TypeDoc et casse le site : attendre une version corrigée
      ou un « override » de minimatch, à trancher.
- [ ] **Documentation de jsbind + guide** (utilisateur) : `doc/jsbind.md` en anglais :
      principes (pas de std::, pas d'exceptions, « first error wins »), macros, types,
      erreurs, promesses, `init()`, `keepAlive`, durée de vie des objets, et un guide pas à
      pas pour écrire un module natif (exemple : `device/gpio`).
- [ ] **Article LinkedIn** (utilisateur) : assez complet, avec de belles images (jumeau,
      architecture...).

## Tests et défauts

- [ ] Défauts ouverts de `doc/known-bugs.md` : les « mineurs » attendent l'utilisateur ;
      ceux relevés pendant les corrections, en écrivant les `.d.ts` et pendant la passe
      des règles de codage.
- [ ] Un test ciblé par défaut corrigé, quand c'est possible sans matériel (demande
      initiale pour les « graves »).
- [ ] `C:\temp` contient des sauvegardes et des scripts des agents (doc-orig, pseudo-*,
      jsbind-orig, doc-trial, final-style, espjs-backup-before-style…) qu'on peut
      supprimer.

## Idées à discuter ou reportées

- [ ] **Threads ou workers** (utilisateur) : PROPOSITION non validée : Web Workers (API du
      web, comme Deno), un runtime QuickJS par worker sur sa tâche, messages copiés par
      `JS_WriteObject` / `JS_ReadObject` dans la boîte aux lettres de la boucle de l'autre
      thread (plus tard `SharedArrayBuffer` + `Atomics`), module du worker = module du
      programme, limites par carte (cher sans PSRAM : un runtime + une pile), modules
      matériels et débogueur au thread principal d'abord, `process.exit()` arrête les
      workers. Questions posées : cas d'usage, API web ou `worker_threads`, debug des
      workers, limites par carte. Note : les tâches du firmware C de la carte cliente
      tiennent sur le fil JS unique (`stdlib/tasks`) ; seul du calcul long justifierait
      des workers.
- [ ] **Tâches préemptées (« faux threads »)** (idée de l'utilisateur, ÉTUDIÉE, REPORTÉE :
      inutile pour les petites tâches) : une tâche = un générateur ; au point de contrôle
      de l'interpréteur (saut en arrière, appel), si la tranche est écoulée et que le cadre
      est celui d'un générateur marqué, sortir avec un nouveau code `FUNC_RET_PREEMPT` ;
      reprise sans valeur ; ordonnanceur en JS dans la stdlib. Pas d'opcode, pas de
      changement de BC_VERSION. Limites : pas de coupure dans une fonction ordinaire ou
      native appelée par la tâche, `return()` impossible sur une tâche préemptée. Écartés :
      threads à la Python (une pile C par thread, fin de « un callback n'est pas
      interrompu »), interpréteur sans pile, workers (≈ 62 Ko par moteur).
- [ ] **Budget de temps pour un script coincé** sur un device autonome (une boucle JS sans
      fin n'est pas vue par le chien de garde, exprès) ; architecture.md 5.5.
- [ ] **FFI** (utilisateur) : appeler du C depuis le JS sans module jsbind (déclarer une
      fonction native et ses types en JS) ; sur quels devices, quelle sécurité, lien avec
      jsbind et le « code C chargeable » abandonné.
- [ ] **OTA, mise à jour du firmware à distance** (utilisateur : DISCUTABLE ; la table de
      16 Mo réserve ota_0 / ota_1, à revoir si l'OTA est abandonnée ; un firmware de
      ~1 Mo tiendrait aussi sur 4 Mo). Pistes : messages Upload Begin / Chunk / End avec un
      type (paquet ou firmware), sur toutes les liaisons ; ESP32 `esp_ota_*` + retour
      arrière automatique (`CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE`) ; RP2350 images A / B
      de la boot ROM ; commande du genre `qjsx device update firmware.bin`.
- [ ] **« Fusible » contre le debug d'une carte en production** (utilisateur) : bloquer
      debug (et sans doute déploiement, lecture des fichiers...) d'une carte livrée ;
      irréversible ou non (eFuse ou drapeau en flash), ce que l'agent bloque, comment une
      carte revient en atelier ; lien avec l'entrée suivante.
- [ ] **Protéger le code d'un programme sur le device** (utilisateur : PLUS TARD) : les
      chaînes du bytecode sont en clair et il se décompile. ESP32 : chiffrement matériel de
      la flash (XTS-AES, clé en eFuse ; l'exécution en place continue de marcher), flag
      `encrypted` sur la partition `packages` (esp_partition_write, pas _raw) + Secure
      Boot ; modes Development / Release (irréversible). Restent en clair : la RAM et la
      liaison pendant `deploy`. RP2350 : boot signé + clé en OTP, pas de déchiffrement
      transparent de la XIP.
- [ ] **Secrets sur un device : NVS chiffrée ?** (idée de l'utilisateur) : nos fichiers
      sont sur LittleFS, pas dans la NVS. ESP-IDF : clés dans `nvs_keys` protégée par le
      chiffrement de la flash, ou clé dérivée d'une clé HMAC en eFuse ; les deux brûlent
      des eFuses : sur une carte de test, jamais sur la carte cliente sans accord.
