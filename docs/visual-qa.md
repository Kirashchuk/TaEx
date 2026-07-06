# Visual fidelity ledger

Reference: `docs/design/trader-terminal-concept.png`.

| Area | Reference | Rendered result | Disposition |
|---|---|---|---|
| Information density | Four-column terminal with bottom activity grid | Same desktop hierarchy and compact data density | Matched |
| Palette | Ink black, thin blue-gray rules, violet headings, gold mark, green/red sides | Same semantic palette with no decorative gradients | Matched |
| Trading focus | Book, chart, trades, order rail visible above fold | Same; lower activity continues below 720px viewport | Intentional viewport constraint |
| Typography | Narrow mono data and compact labels | System mono fallback preserves metrics without third-party font dependency | Intentional operational deviation |
| Responsive behavior | Desktop reference only | Mobile stacks chart, book, order rail, and activity panels without overlap | Added |

Browser QA on 2026-07-06: 1280×720 and 390×844, correct page identity, no framework overlay, no console warnings/errors, sell-side state transition verified, lazy chart completion verified.

