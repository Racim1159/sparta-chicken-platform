# The Wok — Chinese Kitchen & Cocktail Bar website (making of)

A one-page restaurant website for **The Wok — Chinese kitchen by the sea**: a rotating dinner table you can spin, a menu book whose pages turn as you scroll, a cocktail reel, a build-your-own-table pre-order and a one-screen booking form.

This repo shows **how it was made**: screenshots of every section, the prompts used to design and build each part, the process, and pseudocode for the interactive pieces. The source code itself is private.

| | |
|---|---|
| **What** | Static one-page site: HTML, CSS and vanilla JavaScript (no framework, no build step) |
| **Built with** | An AI coding agent (Claude Code) driven by short prompts and screenshots, section by section |
| **Images** | Food flat-lays made with an image model in one chat so they share one style; venue photos from the restaurant |
| **Video** | Three short kitchen clips (wok fire, steam station, line cooks) |

**Read next:**
- [PROMPTS.md](PROMPTS.md): the realistic prompt for every section, plus the image prompts
- [HOW-WE-MADE.md](HOW-WE-MADE.md): the process, decisions and performance work
- [PSEUDOCODE.md](PSEUDOCODE.md): how the interactive parts work, in plain pseudocode

---

## Screenshots

### 1. Hero: the rotating table
A round table seen from above. The table turns to each signature dish, with its name, price and a "view the dish" button.
![Hero rotating table](screenshots/01-hero-rotating-table.png)

### 2. Set your own table
Tap dishes to place them on the table. A live "Your table" ticket adds up the total, and the order carries into the booking form as a pre-order.
![Set your own table](screenshots/02-set-your-own-table.png)

### 3. The kitchen
A full-width kitchen video with the brand line, then combo cards (party box, roast duck feast, wok & spritz for two, sunset table for six).
![Kitchen](screenshots/03-kitchen.png)

### 4. Dining at The Wok
Expanding photo strips. Hover on a laptop, tap on a phone (on phones, scrolling also opens them one after another).
![Dining strips](screenshots/04-dining-strips.png)

### 5. Cocktail reel
A pinned section. Vertical scroll moves the cocktail cards sideways, the cards wobble with the scroll speed, and a jelly ribbon of cocktail names stays with the section.
![Cocktail reel](screenshots/05-cocktail-reel.png)

### 6. Offers
A promo slider: dim sum brunch feast, happy hour, and more.
![Offers](screenshots/06-offers.png)

### 7. The menu book
"Open the book": a 3D menu whose pages turn as you scroll, with chapter chips (Cover, Dim Sum, From the Wok, Roast, Noodles & Rice, Bar & Tea, Tasting).
![Menu book](screenshots/07-menu-book.png)

### 8. Fire & Steam
Two kitchen stations in one frame. A drag handle wipes between the fire video and the steam video.
![Fire and steam](screenshots/08-fire-and-steam.png)

### 9. Every night has a mood
An auto-scrolling strip of bar nights. Hover or tap a card and it lifts, and its details open underneath.
![Every night has a mood](screenshots/09-every-night-has-a-mood.png)

---

*Restaurant name and content are the client's. Shared as a portfolio case study.*
