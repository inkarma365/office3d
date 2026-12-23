# Fonts

The pages take these fonts from our server, so the browser of a visitor never contacts Google.

| Files | Font | License |
|---|---|---|
| `bricolage-grotesque*.woff2` | Bricolage Grotesque, variable (weight 500 to 800, optical size) | `OFL-bricolage-grotesque.txt` |
| `ibm-plex-sans*.woff2` | IBM Plex Sans, variable (weight) | `OFL-ibm-plex.txt` |
| `ibm-plex-mono-*.woff2` | IBM Plex Mono, weights 400 and 500 | `OFL-ibm-plex.txt` |
| `bangers*.woff2` | Bangers (the text in the 3D bubbles) | `OFL-bangers.txt` |

The files are the `latin` and `latin-ext` subsets from Google Fonts (23 December 2026), not changed. `fonts.css` declares them.
The browser downloads a `-ext` file only when the page shows one of its letters.
To add a letter set or a font, add its files here and a `@font-face` rule in `fonts.css`. Do not link another site: the Content-Security-Policy refuses it.
