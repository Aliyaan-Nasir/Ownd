import { IS_MAINNET } from "../../lib/env";

/**
 * A public pilot dashboard with real figures. Cube Composer's has real testnet minutes and payments; on mainnet the
 * developer portal lists the pilot dashboards instead.
 */
export const PILOT_DASHBOARD_HREF = IS_MAINNET ? "/dev" : "/dev/pilot/cube-composer";
