<!-- i18n: translated from instructions.md @74071e32c20c; machine translation, not yet vetted -->

# Erste Schritte

DTIT Repair AI zeigt ein Boardview und den zugehörigen Schaltplan als PDF
nebeneinander. Einen Abschnitt anklicken, um ihn aufzuklappen. **?** zeigt die
Tastenkürzel.

<!-- docker-only -->
## In Docker betreiben (empfohlen)

DTIT Repair AI ist für einen Docker-Container auf einem NAS oder Arbeitsplatzrechner
gedacht. Es durchsucht die eingebundenen Platinen-Ordner und baut daraus eine
Bibliothek aller gefundenen Boards und PDFs. Von Hand muss nichts importiert
werden.

- **`/library`** — hier die Platinen-Ordner einbinden, schreibgeschützt reicht.
  Jeder Unterordner wird zu einer Gruppe in der Bibliothek. Es lassen sich
  mehrere Ordner einbinden, zum Beispiel `/path/MacBooks:/library/MacBooks:ro`.
- **`/data`** — beschreibbar. Dateien, die auf die App gezogen werden, landen
  hier und bleiben nach einem Neustart erhalten.
- Den Host-Port im Browser öffnen. Beim ersten Aufruf wird gefragt, ob die
  Bibliothek indexiert werden soll; danach dort oder unter Einstellungen ▸
  Bibliothek **Bei jedem Start neu indexieren** ankreuzen, oder nach dem
  Hinzufügen von Dateien **Jetzt scannen** drücken.
- Die Bibliothek kann außerdem eine entfernte WebDAV- oder CopyParty-Freigabe
  nach Zeitplan spiegeln (Einstellungen ▸ Bibliothek), und der Container
  aktualisiert sich selbst aus einer signierten Version.

Es lässt sich auch aus dem Quellcode starten, aber die gescannte Bibliothek ist
der Grund für den Container.

<!-- /docker-only -->

## Datei öffnen

- Eine Board-Datei irgendwo auf dieses Fenster ziehen. Unterstützt: `.bvr` /
  `.bv`, `.brd` (OpenBoardView, Cadence Allegro oder EAGLE), `.bdv` / `.asc`,
  `.fz`, `.cae`, `.cad` (GenCAD oder Mentor Neutral), `.pcb` (XZZ), `.tvw`,
  `.pcbdoc` (Altium) und `.kicad_pcb`.
- Auch einen PDF-Schaltplan hineinziehen. Er öffnet sich in einem Seitenpanel
  und wird mit der Platine verknüpft.
- Kein Drag-and-drop (Tablet, Handy)? Die Schaltfläche **Öffnen** in der
  Werkzeugleiste benutzen. Board und PDF zusammen auswählen, dann öffnen sich
  beide.
- **⌘O** / **⌘P** öffnen dieselbe Auswahl.
<!-- docker-only -->
- In Docker den Tab **Bibliothek** öffnen und ein beliebiges Board anklicken.
<!-- /docker-only -->

<!-- docker-only -->
## Die Bibliothek

Der Tab **Bibliothek** in der Seitenleiste ist der Ort, an dem sich das
Docker-Setup auszahlt.

- Zwei Indizes, in dieser Reihenfolge. Der **Dateiindex** durchläuft die
  eingebundenen Ordner und erstellt die Liste der Boards und PDFs — etwa 200
  Dateien pro Sekunde, und alles Weitere hängt davon ab. Der **PDF-Textindex**
  zieht danach den Text jedes Schaltplans für die Volltextsuche heraus; er ist
  langsam, läuft im Hintergrund, startet von selbst, sobald der Dateiindex
  fertig ist, und kann ruhig weiterlaufen.
- **Verknüpfen** ordnet jedem Board seinen Schaltplan zu — nach Name,
  Platinennummer, Ähnlichkeit oder „das einzige PDF im Ordner“. Die Regeln
  lassen sich unter Einstellungen ▸ Bibliothek ändern, mit einer Vorschau,
  bevor etwas geschrieben wird.
- **Platinen-Nr.** gruppiert alles nach Platinennummer und Modell. Byte-gleiche
  Kopien in verschiedenen Ordnern werden nur einmal angezeigt.
- **PDF** durchsucht den Volltext jedes indexierten Schaltplans. Ein Bauteil
  oder einen Wert eingeben und zur Seite springen. PDFs als **Spender**
  markieren, um einen Referenzbestand zu behalten.
- **Ordner** durchsucht die indexierte Datenbank oder das aktuelle Dateisystem.

<!-- /docker-only -->

## Board und PDF verknüpfen

- Auf einem Board-Tab oder PDF-Tab die Schaltfläche **∞** anklicken, um beide
  zu verknüpfen. Danach springt der Schaltplan zum Bauteil, das auf der Platine
  angeklickt wird. **⇶ PDF folgt** auf der Platine schaltet das ein und aus.
- Zwei PDFs lassen sich genauso verknüpfen, um über die Bauteilbezeichnung
  zwischen Blättern zu springen.

## In einem Board-Tab

Die kleinen Overlay-Schaltflächen wirken auf das aktive Board:

- **☰** öffnet das Panel im Tab: **Info**, **Lagen**, **Suche**,
  **Revisionen** und **Arbeitsliste**. Einlagige Boards starten mit Info,
  mehrlagige mit Lagen.
- **⇶** PDF folgt, Schwenken/Zoomen tauschen, einpassen, Hover-Info, **◐**
  Auswahl abdunkeln, Netzlinien, Geister der verdeckten Seite.
- Rechtsklick auf ein Bauteil: ausblenden, nach hinten legen, kopieren, im PDF
  suchen, zur Arbeitsliste hinzufügen. Diodenwerte und Spannungen aus
  **OpenBoardData** erscheinen hier, wenn vorhanden.
- **Umschalt-Klick** auf ein Bauteil fügt es der **Arbeitsliste** hinzu. Die
  Arbeitsliste hält Markierungen und Notizen zu einer Reparatur fest und lässt
  sich exportieren.

## Navigation

- **Ziehen** und **Scrollen** verschieben und zoomen. Die Belegung lässt sich
  unten in *Schnelleinstellungen* ändern, oder **Per Geste einrichten**
  anklicken und die gewünschte Geste vormachen.
- **Zwei-Finger-Zoom** zoomt immer. **Scrollen mit zwei Fingern** wirkt wie das
  Mausrad.
- **Leertaste** wendet zwischen Ober- und Unterseite. Einen Pin oder ein Bauteil
  anklicken, um sein Netz hervorzuheben.
- In einem **PDF** drehen die Schaltflächen rechts neben den Seitenpfeilen die
  Seite, spiegeln sie und schalten zwischen Einzelseite und fortlaufendem
  Scrollen um. Bei fokussiertem PDF drehen **Q / E**, und **⌘↑** spiegelt.

### Tasten wie im Spiel

- **W / A / S / D** verschieben, **Q / E** drehen um 90°, **Shift+W / Shift+S**
  zoomen, **`~`** (die Taste links von `1`) blendet die Bibliothek in der
  Seitenleiste ein und aus.
- **?** öffnet die vollständige Liste der Tastenkürzel.

**AZERTY:** Tastenkürzel richten sich nach der Tastenposition, nicht nach dem
Buchstaben. Verschieben mit Z/Q/S/D, drehen mit A/E.

## Tipps

- Mehrere Boards öffnen. Jedes bekommt einen eigenen Tab. Tabs ziehen, um die
  Ansicht zu teilen.
- Boards werden mit der eingebauten Referenzdatenbank abgeglichen (Marke,
  Familie, Modell) und in IndexedDB zwischengespeichert, dadurch öffnen sie sich
  beim nächsten Mal sofort.
- Wasserzeichen von Werkstätten in Schaltplan-PDFs lassen sich ausfiltern
  (Einstellungen ▸ PDF).

## Rückmeldung

Ein Problem mit einem Parser oder ein Darstellungsfehler? Ein Issue auf
[GitHub](https://github.com/alexeyinwerp/boardripper/issues) anlegen.
Beispieldateien helfen sehr.
