/** An error whose message is safe and useful to show to the person using the app. */
export class UserError extends Error {
  /** `retry` marks a problem that time may fix, such as a site limiting requests. */
  constructor(message, status = 400, retry = false) { super(message); this.status = status; this.retry = retry; }
}
