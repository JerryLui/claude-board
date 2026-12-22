# 42. Rounds are the board's pages, one on screen at a time

2026-08-07, its pager replaced by 173; narrowed by 174

**Context:** why the vertical stack broke, and why per-artifact boards were dropped: DESIGN.md. **Decision:** a thread keeps its single board and rounds become its pages, one on screen at a time, the board opening on its newest. How a reader moves between them is 173's. **Consequences:** the history rail is deleted, so a sent page has to stay readable and read-only in its own place, and two rounds are never visible at once, so a question has to carry what it refers to.
