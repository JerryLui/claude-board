# 42. Rounds are the board's pages, one on screen at a time

2026-08-07, its pager replaced by 173; narrowed by 174; amended 2026-12-22

**Context:** why the vertical stack broke, and why per-artifact boards were dropped: DESIGN.md. **Decision:** a thread keeps its single board and rounds become its pages, one on screen at a time, the board opening on its newest. How a reader moves between them is 173's. A round that arrives comes on screen only for a reader on the newest one, and yields to one with something made there and not sent, a pick, a note or a comment being typed, or at a question whose agent still waits (amended 2026-12-22); the outline marks it either way. **Consequences:** the history rail is deleted, so a sent page has to stay readable and read-only in its own place, and two rounds are never visible at once, so a question has to carry what it refers to.
