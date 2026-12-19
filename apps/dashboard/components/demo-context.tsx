"use client";

import { createContext, useContext } from "react";

// True inside the public read-only demo. AppShell provides it, so client
// code under the shell (the error boundary, forms) can tell a refused demo
// change from a real failure.
export const DemoContext = createContext(false);
export const useIsDemo = () => useContext(DemoContext);
