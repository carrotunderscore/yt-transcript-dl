# YouTube Transcript Downloader (Opera GX)

Lägger till en ruta under varje YouTube-video där du kan välja språk och ladda ned
videons transkript som en `.txt`-fil (eller kopiera det).

## Installera i Opera GX

1. Öppna `opera://extensions` i adressfältet.
2. Slå på **Utvecklarläge** (Developer mode) uppe till höger.
3. Klicka **Läs in okomprimerat** (Load unpacked) och välj mappen
   `yt-transcript-dl` (den här repo-mappen).

Fungerar även i Chrome, Edge och andra Chromium-webbläsare på samma sätt.
4. Ladda om en YouTube-flik.

## Användning

- Rutan **Transkript** visas direkt under videon.
- Välj språk i listan (förval: svenska om det finns, annars videons originalspråk).
- Varje rad får alltid en tidsstämpel, t.ex. `[1:23] text`.
- **⬇ Ladda ned .txt** sparar filen som `<videotitel> - transkript.txt`.
- **Kopiera** lägger texten i urklipp.

## Hur det fungerar

Tillägget anropar samma interna endpoint som YouTubes egen panel "Visa transkript"
(`/youtubei/v1/get_panel`, panelen `PAmodern_transcript_view`). Om det skulle sluta
fungera öppnar det i stället transkriptpanelen på sidan och läser av texten där.
