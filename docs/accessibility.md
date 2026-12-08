# Accessibility

How the wallet stays usable without a mouse and with a screen reader. Read this before adding
anything clickable.

## Clickable means a button or a link

**Everything clickable is a native `<button type="button">`, or an `<a>` when it goes somewhere.**
A native button is reachable with Tab and pressed with Enter or Space, and a screen reader
announces it as a button, all without extra code. A `div` or `span` with a click handler is
mouse-only: it never takes focus, and keys do nothing.

`role="button"` alone does not fix that. It makes a screen reader announce a button that still
cannot be focused or pressed. Making such an element work by hand takes a `tabindex`, a handler
for both Enter and Space and the focus styling, which the native button already has.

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

## Saying what state a control is in

A control that shows state says so to screen readers too:

- `aria-expanded` on a toggle that opens or folds a section, a form or a panel
- `aria-pressed` on an on/off toggle, such as favouriting or hiding a token
- `aria-current` on the tab or item that is the current one

A button that shows only an icon gets an `aria-label`, since a screen reader has no text to read.

## Older components

Some older components still use clickable `span`s and `div`s. They are converted to buttons when
they are touched, starting with the controls the main flows depend on.
