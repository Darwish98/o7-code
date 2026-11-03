---
name: design-taste
description: Use when building or changing anything a person sees (a screen, a page, a HUD, a menu, a game scene, styles). Gives the look a direction and a finish instead of the generic default, and checks it by looking.
---

# Design taste

The default output of a model is the average of everything it has seen: centred card, grey text, one
accent colour, system font, no hierarchy. People notice it at once and stop trusting the product. Your
job is to make something that looks chosen.

1. **Start from the direction.** Read `planning/DIRECTION.md` if it exists: concept, palette, type,
   mood, references, signature moments. Everything you make must look like it belongs to that. If
   there is no direction, write down three words for the feel you are aiming at before you start.
2. **Hierarchy first.** On every screen, decide the one thing the eye should land on, the second, and
   what can recede. Size, weight, colour and space carry that, in that order. If everything is bold,
   nothing is.
3. **Use a system, not values.** Keep colours, spacing and type sizes as named tokens (CSS variables,
   a theme object) on a scale (4/8 px spacing, a type scale such as 12/14/16/20/24/32/48). Never
   scatter one-off hex codes and pixel values.
4. **Type and colour with intent.** One display face with character and one quiet text face is enough
   (open fonts: Google Fonts, Fontsource). Pick a palette with a dominant, a support and one accent
   used sparingly; check text contrast is at least 4.5:1.
5. **Depth and light.** Flat grey on flat grey looks unfinished. Use layered surfaces, soft shadows,
   subtle gradients or lighting that fits the direction. In 3D: real lights, an environment map, tone
   mapping, fog or atmosphere, and a camera that frames the action.
6. **States, not just the happy screen.** Hover, press, focus, empty, loading, error, win and lose all
   need a designed look. A button that does not react to a press feels broken.
7. **Look at it.** Open it in the browser, take a screenshot at the size people will use, and judge it
   against the direction as a stranger would: what looks generic, crowded, misaligned or unfinished?
   Fix the worst thing, then look again. Two passes is normal.

In your reply, say in one sentence what you changed after looking.
