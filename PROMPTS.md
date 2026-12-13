# Prompts

Below are the prompts, one per section, the way they were actually given to the coding agent: short, specific, usually with a reference screenshot attached. After each first build came a few rounds of "fix this" prompts. The useful ones are listed too, because most of the quality came from those rounds.

The image prompts for the food photos are at the end.

---

## 0. Brief (first message)

> Build a one-page website for "The Wok – Chinese kitchen by the sea", a premium Chinese restaurant with a cocktail bar on the beach. Colours: deep crimson, sun yellow, cream, white. Fonts: a wide heavy sans for headings (Archivo Expanded), a condensed poster font for dish and cocktail names (Anton). Plain HTML, CSS and JS only, no framework. Everything has to look very realistic and premium, load fast, and work perfectly on phones. Keep all content (dishes, prices, nights, hours) in one data file so I can edit it.

## 1. Hero: rotating table

> The first screen is a round dinner table seen straight from above, on a cream linen cloth. Put 8 dishes in a ring. The table rotates so one dish at a time faces the reader, with its name in big condensed letters on the left, the price, and a "View the dish" button. Arrows and a drag both rotate it. When a dish is opened, small loose ingredients (chilli, star anise, garlic, lime) fly out around it. Use my transparent dish PNGs. No 3D engine, just CSS transforms.

Follow-ups:
> The dish photos look soft on a big screen. Load a small version first and swap in the big one after it's decoded.
> Add an "Open now · until 23:30" pill that reads the real opening hours.

## 2. Set your own table

> New section "Set your own table". White background, 16:9. Big round table on the left, a one-column dish list on the right with tabs (To start, From the wok, From the roast, Noodles & rice, Something sweet). Tapping + puts the dish on the table with a little drop animation and a ×2 badge if added twice. A sticky "Your table" ticket shows the items and a live total in ₹. "Order with my booking" scrolls to the booking form and carries the order along.

## 3. Kitchen

> Kitchen section: full-width looping video of the wok station, dark overlay, headline "Clean flavours, fierce fire, honest ingredients", a "See the menu" button. Under it, 4 combo cards with photo, tag (Chef's pick, Signature, Date night, Group), rating, old price crossed out and the saving.

## 4. Dining at The Wok

> "Dining at The Wok": a row of tall photo strips (roast duck, dim sum, wok station, hand-pulled noodles, oolong service, Sichuan pantry, dumpling bar, the bar, long tables). One is open wide with its name; the others are thin with vertical labels. Hover opens on laptop. On mobile stack them vertically.

Follow-up:
> On mobile, when I tap a strip it should open that one, but it jumps back to another one.
*(Cause: scroll-driven opening overrode the tap. Fix: after a tap, scroll-opening stays off until you scroll about a third of a screen.)*

## 5. Cocktail reel

> Cocktail section: huge headline "Wildly / Seriously / Deliciously" typing and deleting the first word, then "DELICIOUS." Below, 8 cocktail cards with big orange numbers 01–08. Pin the section and turn vertical scroll into horizontal movement of the cards; the cards tilt a little with the scroll speed. A progress bar "01 / 08" at the bottom.

Follow-up:
> The jelly ribbon with cocktail names should stay with this section on laptop and mobile.

## 6. Offers

> A promo slider in a rounded card: "Hand-folded dim sum brunch feast, Saturday & Sunday, save 30%", "Happy hour", etc. Dish photo on the right, arrows, dots.

## 7. Menu book

> Make the menu a real book. Section "The Menu – Open the book". A closed leather cover with the logo; scroll and the cover opens; keep scrolling and pages turn one by one like paper (slight bend, shadow on the turning page). Left page is a full photo with the chapter name, right page is the dish list with Chinese characters, veg/non-veg marks and dotted leaders to the price. Chapter chips under the book jump to a spread. On phones show one page width and bigger text.

Follow-ups:
> On mobile there's empty space under the book. Remove it and bring the next section up.
> On laptop and mobile the menu text must be sharp and clear.
*(Cause: pages lying flat still had a tiny 3D depth, which scales the text under perspective. Fix: flat pages go to exactly zero depth and only the top page of each pile is drawn.)*

## 8. Fire & Steam

> Two stations, one frame: the fire video on one side and the steam video on the other, with a round drag handle to wipe between them (it sweeps gently by itself until touched). Labels "02 Fire – wok hei at 400°" and "03 Steam – bamboo, slow & soft". Big outlined marquee text "Fire & Steam · Wok Hei · Dim Sum" behind. Add a "Book a reservation" button and a small "Pick your seat in 3D" card.

## 9. Every night has a mood

> Crimson rounded section "At the bar this week – Every night has a mood." An endless auto-scrolling strip of tilted photo cards, each with a day pill and the night's name (Sunset Sessions, Neon Fridays, Ladies Night, Live Sets…). Pause on hover.

Follow-up (with a screenshot of a reference site):
> The explanation should come like this: card = photo + white title bar with a round arrow; the active card lifts and opens a details panel underneath (Category / value, then the description).

## 10. Booking

> One-screen booking card: "Book a table." Date chips (today plus the next days, closed days greyed out), time chips, seat zones with photos (Bar counter, Terrace, Lounge, Sunset deck), guests stepper, name, phone. "Request my table" and "Book in 3D view". On laptop a rotating photo panel with a live ticket that fills in as you choose.

Follow-up:
> On mobile it's too congested. Make it next level with an image.
*(Phones now get the rotating photo as a short cover with the title sitting on it.)*

## 11. Performance pass

> Now optimise load time. Everything should be smooth on mobile, laptop and all devices. All photos and videos stay high quality, but the site has to be fast.

---

## Image prompts (food flat-lays)

All 10 images were made **in one chat** so the light, plates and colour match. Each is placed separately in code.

> I'm building a premium Chinese restaurant website ("The Wok – Chinese Kitchen"). It has an interactive section showing a round dinner table from directly above: 8 dishes sit in a ring on a cream linen tablecloth, the table rotates to each dish, and when a dish is opened, small loose ingredients appear around it. I place every image separately in code, so I need 10 SEPARATE images, one after another, all in exactly the same style. Make image 1 now, then continue with the next each time I say "next".
>
> **Rules for every image**
> - Camera exactly straight down from above (90° top-down flat lay). No perspective, no tilt, no angle.
> - Soft warm daylight from the top-left, soft short shadow toward the bottom-right. Same light in every image.
> - High-end editorial food photography, photorealistic, rich natural colours, very sharp, appetising.
> - Tableware: round, handmade matte off-white speckled stoneware with a thin dark-brown rim, the same set in every image.
> - Images 2–10: transparent background (PNG with alpha). Only the object and its own soft shadow. No tablecloth, no hands, no text, no logos, no chopsticks crossing the edge.
> - Dishes: plate/bowl perfectly round, centred, filling ~90% of a 1024×1024 square.
>
> **The 10 images**
> 1. **linen**: a seamless tileable texture of cream/beige woven linen, flat and evenly lit, fine visible weave, no folds, no shadows, no vignette.
> 2. **dish-xlb**: round bamboo steamer, lid off, lined with a cabbage leaf, 6 xiao long bao with fine pleats, a shaving of black truffle on each.
> 3. **dish-wontons**: shallow bowl of 8 silky red oil wontons in glossy Sichuan chilli oil and black vinegar, crushed peanuts, sesame, spring onion.
> 4. **dish-kungpao**: kung pao prawns: glossy tiger prawns, dried red chillies, roasted cashews, spring onion, Sichuan peppercorns, dark shiny sauce.
> 5. **dish-greens**: fire-tossed baby pak choi, wok-charred edges, golden fried garlic, a few dried chillies.
> 6. **dish-duck**: sliced Cantonese roast duck, mahogany lacquered skin fanned in an arc, plum sauce, cucumber and spring-onion batons.
> 7. **dish-dandan**: deep bowl of dan dan noodles in red chilli-sesame sauce, crispy minced chicken, peanuts, spring onion, 2 bok choy leaves, not yet mixed.
> 8. **dish-friedrice**: prawn wok fried rice, smoky golden jasmine rice, egg, pink prawns, spring onion, a spoon of XO sauce on top.
> 9. **dish-mango**: mango pomelo sago: bright mango cream, sago pearls, mango cubes, pomelo bits, a small mint leaf.
> 10. **props**: one square image with 14 small loose ingredients in a 4×4 grid, none touching: dried chilli, fresh red chilli, star anise, garlic bulb, halved lime, ginger, spring onion, coriander, bok choy leaf, Sichuan peppercorns, 3 cashews, lychee, mint sprig, mango cubes.
>
> If you cannot make a transparent background, use a perfectly flat solid pure black background instead.
