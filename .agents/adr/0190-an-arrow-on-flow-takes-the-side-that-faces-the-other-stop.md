# 190. An arrow on Flow takes the side of a stop that faces the other, one straight line where nothing stands between

2026-12-30, relates to 165, 167, 176

**Context:** every arrow left and entered a stop at its top, so one between two neighbouring lines climbed round a stop, down a lane and back to a stop it could have reached at once. The PM: "arrow should be able to point from down to up here, no need to go around".

**Decision:** an arrow leaves its source on the side that faces the target and enters the target on the side that faces the source, up and down alike. In one column with no stop and no line of words between, it is one straight line; a mission's name above its stops on a narrow window is no such line, the arrow passes behind it. Two stops on neighbouring lines in different columns share the channel between them and need no lane. A stop with words under it is reached at its top; where the words end is reckoned from the widest usual letters, since nothing is measured. A shared wait's arrows rise from its line into their stops from below. A side of a stop has the same five places 4px apart as a lane and a channel: a straight arrow keeps the centre and every other stands beside it, on the stop's round edge, a sixth source on the least-loaded place that is not the straight arrow's. The routes are still worked out from the grid alone, so the server's first paint and the page's repaint cannot differ.

**Rejected:** only the upward arrow on the facing side, which leaves the same detour on the way down; curves and diagonals, which cross stops at any density; routes measured in the browser, which the first paint cannot do.

**Consequences:** the places are given once every arrow is known, lanes first, then channels, then the sides of the stops, so one arrow more can move another by 4px. Only a fold, the stack of done steps or the "+N", can hold more arrows on a side than there are places. How the routes run: `DESIGN.md`, "Arrows run in lanes, or straight".
