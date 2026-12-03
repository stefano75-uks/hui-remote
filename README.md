# HUI Remote: telecomando WiFi per Pro Tools (Android e Windows)

App per **Android** (telefono o tablet) e **Windows** che controlla Pro Tools via WiFi: trasporto, mixer, edit e automazione.
Funziona **senza programmi aggiuntivi da installare**: l'app parla direttamente con Pro Tools usando il **MIDI di rete (RTP-MIDI)**, integrato in macOS e disponibile su Windows con rtpMIDI (gratuito).

```
 App Android / Windows ──WiFi (RTP-MIDI)──▶ Sessione di rete MIDI ──▶ Pro Tools (controller HUI)
                       ◀── LED, fader, meter, nomi tracce, timecode ──
```

## Funzioni
- **Trasporto**: Play, Stop, Rec, RTZ, End, Rew/FF, Loop, QuickPunch, Online, Audition, Pre/In/Out/Post, jog (Scrub/Shuttle), frecce, finestre Mix/Edit/Mem-Loc, Undo/Save.
- **Mixer**: 8 canali per banco (fino a 4 banchi = 32 canali). Fader touch, meter, pan/send, Rec, Solo, Mute, Select, Insert, Auto. Banchi e canali ◀▶, Pan/Send A-E/Input/Output.
- **Edit**: Shift/Ctrl/Option/Alt (bloccabili), Cut/Copy/Paste/Delete/Separate/Capture, F1-F8, gruppi, tastierino numerico per i marker, control room.
- **Automazione**: Off/Read/Touch/Latch/Write/Trim, abilitazioni, plug-in.
- **Modalità Demo** integrata: si prova senza Pro Tools ed è utile per la revisione sugli store.

## Configurazione per gli utenti (una volta sola)

### Pro Tools su Mac
1. *Configurazione MIDI Audio* › Finestra › *Mostra studio MIDI* › icona **Rete**.
2. Crea una sessione (**+**), attivala e imposta *Chi può connettersi* su **Chiunque**. Porta di solito **5004**.
3. Pro Tools › *Setup › Periferiche › Controller MIDI*: Tipo **HUI**, Ricevi da / Invia a = la sessione di rete.

### Pro Tools su Windows
1. Installa **rtpMIDI** (Tobias Erichsen), crea una sessione e attivala. *Who may connect to me*: **Anyone**.
2. Pro Tools: Periferiche › Controller MIDI: Tipo **HUI**, porte = la sessione rtpMIDI.

### Nell'app
⚙ › Modalità *Pro Tools*, inserisci **l'IP del computer** e la porta (5004) › **Connetti**.
Per 16 o più canali crea più sessioni di rete (es. 5004, 5006) e più controller HUI in Pro Tools, nello stesso ordine; nell'app scrivi `5004, 5006`.

## Compilare le app (GitHub Actions: niente da installare sul tuo computer)

1. Crea un repository su GitHub e carica questa cartella (`git push`).
2. Nella scheda **Actions** parte da sola la build **"Build HUI Remote"**. Alla fine scarichi gli **artifacts**:
   - `android` → `HUI-Remote-Android.apk` (si installa direttamente) e `.aab` (per il Play Store)
   - `windows` → `HUI-Remote-Setup-x.y.z.exe` (installer) e `HUI-Remote-Portable-x.y.z.exe` (senza installazione)
3. Per pubblicare una versione: `git tag v1.0.0 && git push --tags`. Viene creata una **Release** con tutti i file scaricabili da chiunque.

### Firma Android per il Play Store
Senza chiave, l'APK è firmato con la chiave di debug: va bene per distribuirlo direttamente, **non** per il Play Store.
Per il Play Store crea una chiave (una volta sola, **conservala**: senza di essa non potrai più aggiornare l'app):
```bash
keytool -genkeypair -v -keystore release.jks -alias huiremote -keyalg RSA -keysize 2048 -validity 10000
base64 -w0 release.jks   # su Mac: base64 -i release.jks
```
Poi in GitHub › Settings › Secrets and variables › Actions aggiungi:
`ANDROID_KEYSTORE_BASE64` (output di base64), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` (huiremote), `ANDROID_KEY_PASSWORD`.

### Windows: firma del codice
L'installer non è firmato, quindi Windows SmartScreen mostra un avviso ("Esegui comunque").
Per eliminarlo serve un certificato di firma del codice (a pagamento) oppure la pubblicazione sul Microsoft Store.

### Compilare in locale (facoltativo)
Serve Node.js 24.
```bash
npm install
npm test               # test protocollo + finto Pro Tools
npm run desktop        # avvia l'app desktop
npm run dist:win       # installer Windows (da Windows)
npm run android:apk    # APK (serve Android Studio / SDK)
```
`npm run fake-pt` avvia un "finto Pro Tools" raggiungibile in rete MIDI, così puoi provare l'app vera senza studio.

## Note per la distribuzione
- **Nome e marchi**: "Pro Tools" e "HUI" sono marchi di Avid. Puoi dire che l'app è *compatibile con* Pro Tools, ma non usare "Pro Tools" nel nome dell'app né il loro logo.
- **ID applicazione**: `it.huiremote.app`. Cambialo prima della prima pubblicazione: in `capacitor.config.json`, `android/app/build.gradle` (`applicationId`) e `package.json` (`build.appId`). Dopo la pubblicazione non si può più cambiare.
- **Versione**: `version` in `package.json` (Windows) e `versionName` in `android/app/build.gradle`. Il `versionCode` Android aumenta da solo a ogni build.
- **Android 17+**: l'app chiede il permesso "dispositivi sulla rete locale", obbligatorio per comunicare con il computer.

## Struttura
```
src/core/hui.js        protocollo HUI (ping, LED, fader 14 bit, V-Pot, meter, display, timecode)
src/core/rtpmidi.js    client RTP-MIDI / AppleMIDI (inviti, sync clock, feedback, sysex segmentati)
src/core/sim.js        simulatore Pro Tools (modalità Demo)
src/app/               interfaccia (main.js) e scelta del trasporto UDP (udp.js)
www/                   pagina dell'app (index.html), app.js compilato da esbuild
electron/              app Windows (UDP via Node dgram)
android/               progetto Android (Capacitor)
plugins/udp/           plugin nativo Android per i socket UDP
tools/                 test e finto Pro Tools
.github/workflows/     compilazione automatica Android + Windows
```
