# Car deal comparison

Compares up to six offers on a car (zero or low APR, cash back, outside loan, paying cash) and names the cheapest that fits the buyer's cash and payment limits. Static, with no dependencies or build step, and separate from the photo site around it.

- `engine.js`: the maths. Pure functions, no DOM.
- `state.js`: input fields, validation, sample data and loading of saved data.
- `app.js`, `index.html`, `style.css`: the page.
- `engine.test.js`: tests. Run `npm test` here (Node 22 or later).

To run it: `python3 -m http.server` in this folder, then open `http://localhost:8000/`.

## How deals are ranked

Each deal's **true cost** is the value today of cash at signing, every payment up to the month the car is sold or paid off, and the balance still owed that month. Later dollars are discounted at what the buyer's savings earn. Deals over the buyer's limits are shown but never win.

Not modelled: leases, tax caps and flat fees, prepayment penalties, deferred first payments, and differences between cars such as resale value or insurance.
