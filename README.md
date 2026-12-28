# Candy Cane Elf

A retro pixel-art climbing game for phones and computers. Help the elf hop from the snowy village up into the night sky and grab the star before the 120-second timer runs out.

**Play:** https://swiftsolves-msft.github.io/candy-cane-elf/

## Controls

- **Phone:** on-screen arrows and Jump
- **Computer:** arrow keys or A and D to walk, Space to jump
- **Controller:** stick or D-pad to walk, any face button to jump, Menu to pause. In menus and for initials, up and down choose, A confirms and B goes back. Built for the Amazon Luna pad over Bluetooth; pads that browsers report in the standard layout (Xbox, PlayStation) work too. Press a button once after the page loads so the browser notices the pad.
- **TV remote:** where the TV's browser passes on its keys, arrows walk, the center button jumps and Play/Pause pauses

## Rules

- Every game builds a new random climb, 8 to 12 screens tall.
- Teddy bears are worth 100 points, footballs and baseball sets (ball, bat and mitt) 50 each, and the hidden game console 250.
- Two wrapped gifts float down by parachute between screens 4 and 8, worth 350 each.
- An alien spaceship zigzags upwards once a game between screens 5 and 8. Catch it for 1,000 points, or 2,000 in a storm. The moment you do, a pizza parachutes in and drifts toward him like the pretzel, with the same cost.
- In one game out of three, a T-rex in a Christmas hat waits on a platform between screens 2 and 4. Visit him for a gold present worth 400.
- A pinball machine stands on one platform. Stand still at it to play for 6 seconds: 275 points, but a little more belly.
- An 80s axe guitar worth 500 sits on one of the icy platforms, always next to a hot dog.
- Pie, cocoa, cookies, the hot dog and the parachuting pretzel (which drifts toward him like a magnet) make the elf fatter, weaken his jump and slow him down. Eat too many and he can't reach the star.
- The platforms on the last 2 screens are icy, so he skids.
- One game in 20 is a foggy storm night: double points, but double belly, float and food penalties, and every platform is slick. Or switch on Winter weather advisory mode before your first move to play one any time. Those scores count too.
- An exercise bike waits on a platform between screens 3 and 5, and another between screens 7 and 8. Stand still on it to work out for 6 seconds and lose all the fat. The timer keeps running.
- Fall more than a whole screen, or run out of time, and he goes splat.
- Each second left when he touches the star adds 10 points.
- Race medals go by pace: gold (6 seconds a screen or faster) adds 500, silver (7) adds 250, bronze (8) adds 100. The timer's color shows the medal still within reach.
- Reaching the star opens the Bonus Round and then Level 2, and the score carries over. A splat before the star ends the game there.
- The top 10 scores are saved with your initials when the game ends. Tap the trophy to see them.

## Bonus Round: the chimney

- The elf climbs by himself. Left leaps to the left wall, right to the right wall.
- Every second survived is worth 10 points, a parachuting present 250, and the alien ship (between 60 and 90 seconds in) 750.
- Falling bricks and rising flames end the round. Then Level 2 starts, and the score carries over.
- Cupcakes, turkeys and candy canes make him fatter and slow his leap.
- Every 15 seconds the chimney scrolls 20% faster and the flames rise 10% faster.

## Level 2: the space station

- It starts as soon as the Bonus Round ends and lasts 90 seconds.
- **Phone:** the on-screen D-pad walks, A jumps and B turns gravity over, so he can walk on the ceiling and under the platforms. **Computer:** arrows or WASD, Z or Space for A, X for B. **Controller:** D-pad, A and B.
- Wrapped gifts are worth 50 points, ornaments 25, a basketball 125, a light blue book 250 and white tennis shoes 300. The shoes also clear all the fat and put gravity right.
- Candy canes, a burger with fries and a Christmas ham weigh him down. The ham follows him and costs 250 points.
- From 30 seconds in, a cap in one of the corners fires a laser every 12 seconds. It bounces 3 to 6 times, and one hit ends the game without a leaderboard entry.
- When time runs out, a gold star appears. Catching it sets off fireworks and ends the game, and a high enough combined total goes on the leaderboard.

The main climb is in `index.html`, the Bonus Round in `level2.html` and Level 2 in `gravity.html`. `index.html` opens the other two in a frame. There is no build step. Art, sounds and music are generated in code.

## Shared leaderboard

Without any setup, scores stay in each player's browser. To share one top 10 between all players:

1. Open [Azure Cloud Shell](https://shell.azure.com) in Bash mode and run:

   ```bash
   git clone https://github.com/swiftsolves-msft/candy-cane-elf && bash candy-cane-elf/deploy.sh
   ```

2. Put the address it prints into `SCORES_URL` in `index.html`.

The game calls a small Azure Function (`api/`), and the function reads and writes an Azure Storage table with its own managed identity. There are no storage keys: `infra/main.bicep` turns key access off. Don't put a storage key in `index.html` or build one in from GitHub secrets, because everything GitHub Pages serves is public.

There are two boards. Today's top 10 starts afresh at 7 AM Eastern and is always shown first; the all-time top 10 never resets and has its own tab. Past days stay in the table, each under its own partition key, such as `day-2026-12-26`. All-time scores are under `top`.

Players can also send a comment when a game ends. Comments go to the `feedback` table with the score and initials. `deploy.sh` prints a private link for reading them as a transcript; run it again to see the link again. To replace the link, delete the `FEEDBACK_KEY` setting on the function app and run `deploy.sh`.

The game also reports each visit and game to the `plays` table: how it ended, time played, score, highest screen and items collected. IP addresses are never stored, only a scrambled code that tells visitors apart and the country, looked up on the server in the public [user-country](https://github.com/sapics/ip-location-db) list. Run `deploy.sh` now and then to refresh that list. The totals are on a second private page that `deploy.sh` prints.

The API can't tell a real score from a made-up one under the limit. Delete unwanted rows from the `scores` table in the Azure portal.

To remove everything: `az group delete --name candy-cane-elf`
