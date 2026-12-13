# How we made it

## 1. Start from content, not layout
Every dish, price, cocktail, bar night, opening hour and offer lives in one data file. Sections read from it. The owner can change a price without touching any layout, and the same dish data feeds the hero table, the "Set your own table" list, the menu book and the pre-order total.

## 2. One section at a time, with screenshots
Each section was built from a short prompt (see [PROMPTS.md](PROMPTS.md)). Then we looked at a real screenshot on a laptop and a phone, and sent a "fix this" prompt. Most sections took 2–4 rounds. Reference screenshots from other sites ("the explanation should come like this") were the fastest way to describe an interaction.

## 3. Images that belong together
- **Food flat-lays:** all 10 were made in one image-model chat with fixed rules (top-down camera, light from top-left, the same stoneware, transparent background), so they sit on the same table without looking pasted. Each dish ships in two sizes: a small one for the first paint, then a large one swapped in after it decodes.
- **Venue and bar photos:** the restaurant's own photos, converted to WebP and sized for where they appear.
- **Video:** three short kitchen clips. Each has a poster image so the frame is never empty.

## 4. Motion without a 3D engine
Everything moves with CSS transforms driven by small scripts:
- the **hero table** is a rotated circle with counter-rotated dishes;
- the **menu book** is a stack of page "leaves" with 3D rotateY flips, driven by scroll position;
- the **cocktail reel** is a pinned section where vertical scroll becomes horizontal movement;
- the **jelly ribbons** are SVG text on a wavy path that ripples and reacts to the mouse.

## 5. Mobile is its own design
Not just "shrink it":
- the dining strips stack vertically and open as you scroll (a tap wins over the scroll);
- the menu book shows one page width with larger text, and the next section slides up into the empty space under it;
- the booking card becomes one screen with the photo as a short cover;
- the bar-night cards open their details on tap.

## 6. Performance pass
We measured with a headless browser: bytes per section, and frame rate while scrolling, on a laptop profile and a slowed-down phone profile (slow 4G, 4× slower CPU). Then we fixed what the numbers showed:

| Problem found | Fix |
|---|---|
| A 3.5 MB kitchen video downloaded on page open (phones) | Videos load only when scrolled near, play only while visible, and pause off-screen |
| Full-size videos on phones | A separate 540p phone version of each clip (35–55% smaller); laptops keep full quality |
| A hidden animated ribbon under the bottom ticker redrew its shadow every frame | Removed. Same-section scroll test went from 19–43 fps to a steady 48–54 fps |
| Scroll scripts re-measured the page layout every frame (reel, nav, book, parallax) | Positions measured once and re-measured only when the page size changes; loops skip frames where nothing moved |
| Embers drew a canvas blur on every particle | One pre-blurred glow sprite, drawn many times |
| Two unused font families were downloaded | Removed; the remaining fonts load in one request |
| Menu text looked soft | Pages lying flat use exactly zero 3D depth; the book snaps to whole pixels |

What we did **not** do: squeeze the photos harder. They were already near the limit, and more compression would have shown.

## 7. Checks before each hand-off
- Screenshot at 1600×900 (laptop) and 390×844 (phone) after every change.
- Tap tests on the touch profile for strips, cards and the booking flow.
- A load-and-scroll run that lists the biggest downloads, so nothing heavy slips in unnoticed.
