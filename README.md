[![make.fun rank](https://make.fun/badge/news-image-20261128/ardimakefun/news-image-20261128/rank.svg)](https://make.fun/bounty/news-image-20261128?utm_campaign=news-image-20261128)
[![make.fun reward](https://make.fun/badge/news-image-20261128/ardimakefun/news-image-20261128/reward.svg)](https://make.fun/bounty/news-image-20261128?utm_campaign=news-image-20261128)
[![make.fun](https://make.fun/badge/news-image-20261128.svg)](https://make.fun/bounty/news-image-20261128?utm_campaign=news-image-20261128)

# THE WORLD TODAY — Saturday, 28 November 2026

https://make.fun/bounty/news-image-20261128

A newspaper front page that sums up the world's news of Saturday, 28 November
2026, in a single image: the M5.0 Los Angeles earthquake as the lead story,
plus 12 more verified stories — the Kunar school blast, the MSF clinic strike
in Gaza, the record Russia–Ukraine drone night, Netanyahu's offer to Eisenkot,
the eight-nation call for Palestinian elections, the Canary Islands migrant
tragedy, France's small protests, Taiwan's local elections, record Black Friday
online sales, the World Liberty token slide, Brentford's 4-0 win over
Manchester United, and the death of Beach Boys founder Mike Love.

`main.ts` (Node, standard library only) draws the whole page from scratch —
its own 5×7 bitmap font, its own palette raster canvas, and its own PNG
encoder (CRC32, Adler-32, fixed-Huffman DEFLATE) — and writes
`entry.png` (1024×1024, under 1 MiB) to `$MAKEFUN_OUTPUT_DIR` or `/output`.
The run is fully deterministic: two runs produce byte-identical output.

Run it with:

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
```
