import { Btn, Ic, PageHead } from "@crumb/ui";
import { AccountsTableSkeleton } from "./AccountsTableSkeleton";

export default function Loading() {
  return (
    <>
      <PageHead
        crumb="Accounts"
        title="Customer accounts"
        actions={
          <>
            <Btn icon={<Ic.doc style={{ width: 12, height: 12 }} />}>Export</Btn>
            <Btn variant="primary" icon={<Ic.plus style={{ width: 12, height: 12 }} />}>Add account</Btn>
          </>
        }
      />
      <AccountsTableSkeleton />
    </>
  );
}
