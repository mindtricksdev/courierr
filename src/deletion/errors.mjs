// Why a check of a deletion ends early (../deletion.mjs handles each).

/** It can't be told whether it's still there: nothing is removed. */
export class CantTell extends Error {}

/** The same, just after a start: the app may still be starting too, it's tried again. */
export class NotYet extends Error {}

/** Courierr stops while a deletion is being checked: it stays in the state file and is checked at the next start. */
export class Stopped extends Error {}

/** Too many removals came at once: the check is held for a person to confirm. */
export class Held extends Error {}
