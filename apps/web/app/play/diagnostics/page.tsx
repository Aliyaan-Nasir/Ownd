import type { Metadata } from "next";
import { DeviceCheck } from "../../../components/check/DeviceCheck";

export const metadata: Metadata = { title: "Phone check" };

/** Under /play so it gets the same cross-origin isolation headers as the play page it predicts. */
export default function Page() {
  return <DeviceCheck />;
}
