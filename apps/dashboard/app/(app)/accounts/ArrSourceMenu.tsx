"use client";

import { useRouter } from "next/navigation";
import { Dropdown } from "@crumb/ui";

// "Add ARR" on the Accounts page while no account has ARR yet: one menu of
// the places ARR can come from, each opening the page that connects it.
const SOURCES = [
  { value: "/settings/integrations#stripe", label: "Stripe" },
  { value: "/settings/integrations#hubspot", label: "HubSpot" },
  { value: "/settings/integrations#salesforce", label: "Salesforce" },
  { value: "/settings/integrations#intercom", label: "Intercom" },
  { value: "/settings/install", label: "Your app's sign-in token" },
  { value: "/accounts/import", label: "Spreadsheet" },
];

export function ArrSourceMenu() {
  const router = useRouter();
  return (
    <Dropdown
      ariaLabel="Where your revenue lives"
      value=""
      placeholder="Add ARR"
      onChange={(href) => router.push(href)}
      options={SOURCES}
    />
  );
}
