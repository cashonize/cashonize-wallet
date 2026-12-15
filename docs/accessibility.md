# Accessibility

Cashonize works with only a keyboard and with a screen reader: since v0.18.1 every control can be
reached with Tab, pressed with Enter or Space, and tells a screen reader what it is and what state
it is in. If something cannot be reached or understood that way, please
[open an issue](https://github.com/cashonize/cashonize-wallet/issues).

The rest of this page is how the wallet stays that way. Read it before adding anything clickable.

## Clickable means a button or a link

**Everything clickable is a native `<button type="button">`, or an `<a>` when it goes somewhere.**
A native button is reachable with Tab and pressed with Enter or Space, and a screen reader
announces it as a button, all without extra code. A `div` or `span` with a click handler is
mouse-only: it never takes focus, and keys do nothing.

`role="button"` alone does not fix that. It makes a screen reader announce a button that still
cannot be focused or pressed. Making such an element work by hand takes a `tabindex`, a handler
for both Enter and Space and the focus styling, which the native button already has.

A row that holds other controls can keep its mouse click as a bigger target, but a button cannot
hold buttons, so the keyboard's way to the same action is a button inside the row.

A `q-menu` opens from whatever element it sits in, so its trigger has to be a button too: a menu
inside a `q-icon` is as mouse-only as a clickable `span`.

## Looking like a link, a pill or a header

**The `.plain-button` class (`src/css/app.css`) takes chota's button look off**, so a button can
draw itself as a link, a toggle, a list header or a whole row. A component's scoped styles take
precedence over it, their attribute selector making them more specific. Two things to keep in
mind when turning an element into a button:

- A button sizes to its content, even with `display: block`: a header or row that should span
  its container needs `width: 100%`.
- A button may only hold phrasing content, so a row with `div`s inside uses `span`s with
  `display: block` instead, and a control such as an info popup sits beside the button rather
  than in it.

## Keys reach the containers too

A mouse click inside a container is stopped with `@click.stop`, but a key press reaches the
container's own key handlers as well:

- A dialog that closes on Enter has to ignore Enter on its buttons and links, or copying a value
  closes the dialog.
- A `q-menu` attached to a row opens on an Enter keyup anywhere inside that row, so a button in
  the row also stops its Enter (`@keyup.enter.stop`).

## Saying what state a control is in

A control that shows state says so to screen readers too:

- `aria-expanded` on a toggle that opens or folds a section, a form or a panel
- `aria-pressed` on an on/off toggle, such as favouriting or hiding a token
- `aria-current` on the tab or item that is the current one

A button that shows only an icon gets an `aria-label`, since a screen reader has no text to read.
An image inside a labelled button gets an empty `alt`, so it is not read out as well.
