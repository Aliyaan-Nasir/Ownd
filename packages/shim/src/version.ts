/** Version of the pause shim, sent to the play page in `ready` (at most 32 characters). */
export const SHIM_VERSION = "1.1.0";

/** Where every game origin serves the shim; builds inject a script tag pointing here. */
export const SHIM_PATH = "/__ownd/shim.js";

/** The tag builds insert as the very first child of <head>. */
export const SHIM_SCRIPT_TAG = `<script src="${SHIM_PATH}"></script>`;
