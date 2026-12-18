# Self-hosted fonts

Loaded by `app/layout.tsx` through `next/font/local`, so the build never
contacts Google Fonts (see https://github.com/vercel/next.js/issues/99114).

| File | Source in `google/fonts` (commit `ff5f6bc`) | Weights declared | Licence |
| --- | --- | --- | --- |
| `Syne-Variable.woff2` | `ofl/syne/Syne[wght].ttf` | 400-800 | `OFL-Syne.txt` |
| `DMSans-Variable.woff2` | `ofl/dmsans/DMSans[opsz,wght].ttf` | 300-600 | `OFL-DMSans.txt` |
| `JetBrainsMono-Variable.woff2` | `ofl/jetbrainsmono/JetBrainsMono[wght].ttf` | 400-500 | `OFL-JetBrainsMono.txt` |

The official TTFs were converted to WOFF2 with fontTools and subset to the
characters and OpenType features that Google Fonts serves for each family.
DM Sans has its optical size axis pinned at 14, which is also what Google
serves. Replacing these files with the raw TTFs would change how text looks.
