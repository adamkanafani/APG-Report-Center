/**
 * The required-update number. Raise it by one (and push) to make every open copy of the app stop
 * working until it's closed and reopened, which installs the update. Leave it alone for routine
 * updates: those still install on each person's next normal restart without interrupting them.
 *
 * How it works: each running copy has the number it was built with. Every few minutes it reads
 * this file from GitHub's main branch (see updateCheck.ts); if GitHub's number is higher, every
 * page shows a full-screen "restart to update" message.
 *
 * Keep this line's format: the check reads the number with a simple pattern.
 */
export const REQUIRED_VERSION = 2;
