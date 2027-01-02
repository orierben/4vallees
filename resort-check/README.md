# Automatic resort check

Runs the same accuracy checks on any ski resort, inside the real app. Prepared now, to be used when more resorts are added (after the ski holiday).

**A resort goes into the app only with the verdict PASS.** "Not checked" never counts as passed.

## The rule
Every new feature in the app, and every new kind of test, also gets a check in `check.py` / `page.js`:
1. Add the check. 2. Add a deliberate fault for it in `selftest.py` where that is possible. 3. Raise `REVIEWED_APP` in `check.py` to the new app version.
If step 3 is forgotten, the check `rule.up-to-date` fails for every resort.

## Adding a resort
1. Copy `resorts/_template.json`, fill in the area, start view and places (positions from OpenStreetMap).
2. `python3 fetch_data.py resorts/<name>.json`
3. `python3 check.py resorts/<name>.json` → report in `reports/`
4. Look at every finding. Fix it, or write it under `accepted` with the reason.
5. Phone numbers, avalanche region, webcams, weather point and data permission are confirmed by hand against the official source (`confirmed_by_hand`).

The full check takes more than half an hour on a slow computer. `--part 1`, `2`, `3` and `4` each do a quarter of the screen checks; the GitHub workflow runs all four at the same time. **The verdict is PASS only when all four parts pass.** Without `--part` everything runs in one go.

`python3 selftest.py` breaks things on purpose and shows that the check notices.
Needs internet for the height checks. Needs Python with `playwright` and `pillow`, and Chrome.

## What is checked
- **Data:** amount, age, colours, names, duplicates, shapes, nothing cut at the edge
- **Official status:** every lift and run in the resort's list is found on the map
- **Routes:** every place to every place; no jumps; follow the mapped line; no harder run without saying so; correct end; closed lifts never used
- **Heights:** nobody is sent uphill; the planner takes every lift upwards, also when the map draws it the other way
- **Reach:** every lift, run and mountain restaurant; a way back to a village from every lift
- **View:** the app opens flat (2D); zoomed in on 3D, the camera stays above the ground; flying to a place ends without a jump; a chosen place is seen from above and the map stays there, also while "my location" is on
- **Smooth:** moving the map never waits for the graphics chip
- **Screen:** the first-time tour; bars never cover each other; taps, search, emergency position, program errors; speed and distance are measured only after Start and on the mountain, not in the car
- **First aid:** first-aid posts and defibrillators (aid.json) lie in the ski area; the ski patrol's direct numbers must be looked up by hand for each resort; each one is shown with the name of its place; places left out by hand (`AID_OUT` in the app) must not come back
- **SOS first:** a friend's SOS closes the first-time tour at once and nothing covers it
- **Icons on top:** routes, tracks and the chosen run never cover an icon
- **Voice:** one voice for the whole sentence, names included; left and right fit the bend between two runs, and are never said at a lift
- **Zooming out:** the first picture after a fast zoom out is covered by the map everywhere, never white
- **Home screen:** the search opens on Areas and finds everything from there; SOS can be pressed on the map and while navigating
- **Closed sign:** closed runs and lifts carry a clear sign, above the lines
- **Two ends:** a route really leads to the chosen top or bottom of a run or lift
- **Toilets:** each has a source (OpenStreetMap id) and lies at most 350 m from a run or lift; the list (`TOILETS` in the app) is made by hand for each resort
- **Hazards:** a friend's mark appears, warns nearby, can be hidden and removed; false, old or broken ones are refused
- **Bars:** a bar is only called a bar
- **Moving the map:** with real finger movements, zooming in flat never enters a mountain; runs and lifts stay while zooming out; what is tapped moves to the middle; while navigating only the route stands out, the other runs go pale
- **Phones in dark mode:** browsers that darken pages by themselves (Samsung) are told to leave the app light
- **Opening from the saved copy:** also when the host sends index.html on to another address, and with a broken copy left by an older version
- **Lifts:** each hangs as a straight cable in the air between its stations, never touches the ground and never has the colour of a run
- **Rental shops:** every shop has an official source, a phone and a way there, and lies at the resort; broken skis lead to a shop, an injury always to the emergency page
- **Rules and signs:** open from the menu; every sign is explained, every rule has its drawing
- **Closed signs:** never lie on a run or lift that is open, at any zoom
- **Invite to a group:** opens by itself once, then waits behind “Friends” and can be declined; an Android phone is offered to install the app
- **The snowman:** understands common questions, the nearest place really is the nearest, says so when he doesn’t know, an injury leads to the emergency page, never covers an alert; he welcomes a new user and leads the tour; the keyboard never hides his panel, a question can be sent with a button and takes the place of the last one; four questions to tap at the start, “More questions” shows all of them by subject, each one is answered in Hebrew and followed by two more; the rules of the slope (FIS, the same everywhere) with drawings, and the signs: only those the resort itself shows, looked up by hand for each resort; he blinks and moves a little now and then, never while the map moves
- **Opening film:** the first picture is there before the big files arrive; the film can start by itself on a phone; without the film the opening still makes way for the map
- **Saved map:** thousands of saved map pictures do not delay the start of an iPhone (they are not in Cache Storage); those saved by older versions move over without loss and are there without signal
- **Map styles:** satellite and topographic maps keep the same colours from afar and from near
- **True heights:** every lift hangs above the mountain that is drawn (measured against swisstopo's model); each end of a lift has a dot, former runs are not drawn, the zip line follows the resort's list, the 2D/3D button and the colours of speed tell the truth; names of runs are readable and a knot of a few metres is no blob
- **Updating:** after an upload the new version is there at the first opening, and at the first press of the update button
- **Tidy map:** no stairs or loose nameless bits drawn as runs; names are not placed anew in every frame
- **Graphics memory:** the map stays small enough for a phone, and comes back by itself if the phone stops drawing it
- **Hebrew:** all screens and spoken directions: no sentence left in English, nothing beyond the edge of the screen, minus signs on the right side
- **Own details:** nothing left over from another resort, and nothing that needs the old address; what is online is compressed (other resorts, `selftest.py`: run them on the readable `app/` of the source)
