# Accessibility

Cashonize should be usable by anyone who holds Bitcoin Cash, whether they use a mouse, only a
keyboard, or a screen reader. Since v0.19.0 every control in the wallet can be reached with Tab
and pressed with Enter or Space, and tells a screen reader what it is and what state it is in.

The wallet has not been audited against WCAG, so it makes no formal conformance claim. The rules
below are how it stays usable, and the limitations are the gaps we know of.

## What works today

- **Keyboard**: every action is a native button or link, reached with Tab and pressed with Enter
  or Space. The focused control shows a ring in the brand green, in light and dark mode.
- **Screen readers**: controls announce themselves as buttons or links. Icon-only buttons have a
  label, toggles say whether they are open or on, and the navigation says which tab is current.
- **Display**: a dark mode, and loading placeholders that stop pulsing when the system asks for
  reduced motion. The interface is translated into seven languages, and amounts follow the
  number format of your region.

## Known limitations

- **Pinch-zoom is turned off on phones.** The page asks mobile browsers not to scale it. On
  desktop, browser zoom works.
- **Some rows are bigger mouse targets than keyboard targets.** A row that holds other controls
  (the history, the address lists, the wallet list, UTXO management) opens with a click anywhere
  on it, while the keyboard reaches the same action through a button inside the row.
- **A QR code that copies on click** has a copy button beside it, which is the keyboard's way to
  copy.

## Reporting a problem

If something cannot be reached or understood with your keyboard or screen reader, please
[open an issue](https://github.com/cashonize/cashonize-wallet/issues). Say which screen and
control, and which browser or app and assistive technology you use.

## For contributors

Read this before adding anything clickable.

### Clickable means a button or a link

**Everything clickable is a native `<button type="button">`, or an `<a>` when it goes somewhere.**
A native button is reachable with Tab and pressed with Enter or Space, and a screen reader
announces it as a button, all without extra code. A `div` or `span` with a click handler is
mouse-only: it never takes focus, and keys do nothing.

`role="button"` alone does not fix that. It makes a screen reader announce a button that still
cannot be focused or pressed. Making such an element work by hand takes a `tabindex`, a handler
for both Enter and Space and the focus styling, which the native button already has.

A `q-menu` opens from whatever element it sits in, so its trigger has to be a button too: a menu
inside a `q-icon` is as mouse-only as a clickable `span`.

### Looking like a link, a pill or a header

**The `.plain-button` class (`src/css/app.css`) takes chota's button look off**, so a button can
draw itself as a link, a toggle, a list header or a whole row. A component's scoped styles take
precedence over it, their attribute selector making them more specific. Two things to keep in
mind when turning an element into a button:

- A button sizes to its content, even with `display: block`: a header or row that should span
  its container needs `width: 100%`.
- A button may only hold phrasing content, so a row with `div`s inside uses `span`s with
  `display: block` instead, and a control such as an info popup sits beside the button rather
  than in it.

### Keys reach the containers too

A mouse click inside a container is stopped with `@click.stop`, but a key press reaches the
container's own key handlers as well:

- A dialog that closes on Enter has to ignore Enter on its buttons and links, or copying a value
  closes the dialog.
- A `q-menu` attached to a row opens on an Enter keyup anywhere inside that row, so a button in
  the row also stops its Enter (`@keyup.enter.stop`).

### Saying what state a control is in

A control that shows state says so to screen readers too:

- `aria-expanded` on a toggle that opens or folds a section, a form or a panel
- `aria-pressed` on an on/off toggle, such as favouriting or hiding a token
- `aria-current` on the tab or item that is the current one

A button that shows only an icon gets an `aria-label`, since a screen reader has no text to read.
An image inside a labelled button gets an empty `alt`, so it is not read out as well.

### Checking a change

Tab through the change without a mouse: every control is reached, its focus ring shows, Enter
and Space both press it, and nothing around it reacts as well.
