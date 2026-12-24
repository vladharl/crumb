// Crumb for React Native. Wires the core queue to the app: sends what waits
// at start, when the app comes back to the foreground, and (with NetInfo)
// when the network comes back.
//
//   import AsyncStorage from "@react-native-async-storage/async-storage";
//   import NetInfo from "@react-native-community/netinfo";   // optional
//   import { startCrumb } from "@crumb/react-native";
//
//   export const crumb = startCrumb({
//     baseUrl: "https://crumb.example.com",
//     storage: AsyncStorage,
//     netInfo: NetInfo,
//     appVersion: "4.2.1",
//   });
//   crumb.identify({ token: () => api.get("/crumb-token") });
//   await crumb.submit({ type: "bug", title: "Checkout spins forever" });
import { AppState, Platform } from "react-native";
import { Crumb, type CrumbOptions, type DeviceContext } from "./core";

export * from "./core";
export { CrumbButton, CrumbProvider, useCrumb, type CrumbProviderProps, type Recorder } from "./screens";

type NetInfoLike = {
  addEventListener(cb: (s: { isConnected: boolean | null }) => void): () => void;
};

export type StartOptions = Omit<CrumbOptions, "context"> & DeviceContext & { netInfo?: NetInfoLike };

export function deviceContext(extra: DeviceContext = {}): DeviceContext {
  const platform = Platform.OS === "ios" || Platform.OS === "android" ? Platform.OS : undefined;
  const v = String(Platform.Version ?? "");
  const constants = (Platform as unknown as { constants?: { Model?: string; Release?: string } }).constants ?? {};
  const os = platform === "ios" ? `iOS ${v}` : platform === "android" ? `Android ${constants.Release ?? v}` : undefined;
  let locale: string | undefined;
  try { locale = Intl.DateTimeFormat().resolvedOptions().locale; } catch { /* no Intl */ }
  return { platform, os, device: constants.Model, locale, ...extra };
}

export function startCrumb(opts: StartOptions): Crumb & { stop(): void } {
  const { netInfo, platform, os, device, appVersion, channel, locale, ...rest } = opts;
  const crumb = new Crumb({
    ...rest,
    context: deviceContext(Object.fromEntries(
      Object.entries({ platform, os, device, appVersion, channel, locale }).filter(([, v]) => v !== undefined),
    ) as DeviceContext),
  }) as Crumb & { stop(): void };
  const kick = () => { void crumb.flush().catch(() => undefined); };
  const app = AppState.addEventListener("change", s => { if (s === "active") kick(); });
  let wasOnline = true;
  const net = netInfo?.addEventListener(s => {
    const on = s.isConnected !== false;
    // Network back: send now, whatever the wait said.
    if (on && !wasOnline) void crumb.flush({ force: true }).catch(() => undefined);
    wasOnline = on;
  });
  kick();
  crumb.stop = () => { app.remove(); net?.(); };
  return crumb;
}
