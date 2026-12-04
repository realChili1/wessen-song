# Wessen Song? – Anleitung

Ein Song aus euren **gelikten Spotify-Songs** läuft, und alle raten am eigenen Handy, wem er gehört.
Perfekt, während ihr im Discord-Call sitzt.

## So wird gespielt

1. Einer erstellt einen Raum und schickt den Einladungslink in den Discord-Chat.
2. Alle öffnen den Link am Handy, geben ihren Namen ein und tippen auf **Mit Spotify verbinden**.
   Das Spiel lädt bis zu 300 gelikte Songs pro Person.
3. Der Host (👑) wählt Runden und Zeit und startet das Spiel.
4. In jeder Runde kommt ein Song. Jeder drückt ▶ und tippt auf die Person, der der Song gehört.
   - Richtig geraten: **100 Punkte** plus bis zu **50 Bonus**, je schneller du warst.
   - Ist es **dein** Song, siehst du einen geheimen Hinweis 🤫. Tipp trotzdem auf jemanden, damit keiner was merkt.
     Für jeden, der falsch rät, bekommst du **25 Punkte**.
   - Haben mehrere Leute denselben Song gelikt, zählen alle als richtig.
5. Nach jeder Runde siehst du die Auflösung und wer worauf getippt hat. Am Ende gibt's ein Siegertreppchen.

**Musik:** Normalerweise hat jeder den Player auf dem eigenen Handy. Ihr könnt in den Einstellungen auch
**„Musik nur beim Host“** einschalten. Dann spielt nur der Host den Song ab und teilt den Ton im Discord-Call
(Bildschirm oder Ton teilen). Wer im Browser nicht bei Spotify angemeldet ist, hört eventuell nur eine kurze Vorschau.

---

## Einrichtung (einmalig, ca. 15 Minuten)

Das Spiel braucht einen kleinen Server im Internet, damit alle Handys miteinander reden können.
Am einfachsten geht das kostenlos mit **Render**.

### Schritt 1: Server bei Render starten

Der Code liegt schon in deinem GitHub-Repository, inklusive fertiger Render-Einstellungen (`render.yaml`).

1. Melde dich bei <https://render.com> mit deinem GitHub-Konto an.
2. **New +**, dann **Blueprint**, dann das Repository `wessen-song` auswählen.
3. Render fragt nach `SPOTIFY_CLIENT_ID` und `SPOTIFY_CLIENT_SECRET`. **Lass beide erstmal leer**, die trägst du in Schritt 3 ein.
4. Auf **Apply** oder **Deploy** klicken. Danach steht beim Service oben deine Adresse, zum Beispiel
   `https://wessen-song-abcd.onrender.com`. **Diese Adresse brauchst du gleich.**

### Schritt 2: Spotify-Entwickler-App anlegen

> ⚠️ Spotify erlaubt das nur, wenn **du** (der Ersteller der App) **Spotify Premium** hast.
> Außerdem können sich höchstens **5 Spotify-Konten** pro App anmelden (Spotify-Regel seit Februar 2026).
> Wer darüber hinaus mitspielt, kann seine Songs einfach **per Link** einfügen (das geht in der Lobby).

1. Geh auf <https://developer.spotify.com/dashboard> und melde dich mit deinem Spotify-Konto an.
2. **Create app**:
   - **App name:** Wessen Song
   - **App description:** Ratespiel mit Freunden
   - **Redirect URI:** deine Render-Adresse plus `/callback`, also zum Beispiel
     `https://wessen-song-abcd.onrender.com/callback`. Dann auf **Add** klicken.
   - Bei **Which API/SDKs are you planning to use?** einen Haken bei **Web API** setzen.
   - Den Bedingungen zustimmen und **Save** klicken.
3. In der App auf **Settings**. Dort findest du die **Client ID** und unter **View client secret** das **Client Secret**.
4. Unter **User Management** trägst du alle Mitspieler ein (Name und **die E-Mail ihres Spotify-Kontos**).
   Dich selbst brauchst du dort normalerweise nicht einzutragen.

### Schritt 3: Spotify-Daten bei Render eintragen

1. Bei Render in deinem Web Service auf **Environment**.
2. Bei den zwei Variablen die Werte eintragen:
   - `SPOTIFY_CLIENT_ID` = deine Client ID
   - `SPOTIFY_CLIENT_SECRET` = dein Client Secret
3. Speichern. Render startet den Server neu.

Fertig! Öffne deine Render-Adresse und los geht's. 🎉

---

## Gut zu wissen

- **Erster Aufruf dauert lange?** Der kostenlose Render-Server schläft nach 15 Minuten ohne Benutzung ein.
  Beim ersten Öffnen dauert es dann bis zu einer Minute. Öffne den Link also kurz bevor ihr spielt.
- **Räume verschwinden**, wenn der Server neu startet. Dann einfach einen neuen Raum erstellen.
- **„Spotify hat abgelehnt“** heißt meistens: Die Person ist nicht unter *User Management* eingetragen,
  oder die E-Mail stimmt nicht mit ihrem Spotify-Konto überein.
- **„INVALID_CLIENT: Invalid redirect URI“** heißt: Die Redirect-URI im Spotify-Dashboard stimmt nicht genau
  mit `https://DEINE-ADRESSE.onrender.com/callback` überein.
- Das Spiel speichert keine Spotify-Passwörter. Es liest nur einmalig eure gelikten Songs aus
  (Berechtigung `user-library-read`) und vergisst den Zugang danach.

## Lokal am PC testen (optional)

Du brauchst [Node.js](https://nodejs.org) ab Version 18. Weitere Pakete sind nicht nötig.

```bash
SPOTIFY_CLIENT_ID=... SPOTIFY_CLIENT_SECRET=... node server.js
```

Dann <http://127.0.0.1:3000> öffnen. Für den Spotify-Login lokal musst du im Spotify-Dashboard zusätzlich
`http://127.0.0.1:3000/callback` als Redirect-URI eintragen. (Andere Handys erreichen deinen PC so aber nicht,
zum Spielen mit Freunden also Render nehmen.)
