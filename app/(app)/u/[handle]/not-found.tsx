import { MagnifyingGlassIcon } from "@phosphor-icons/react/dist/ssr";
import { Page, EmptyState } from "@/components/shell/page";
import { SearchOpener } from "@/components/shell/search-button";

export default function MemberNotFound() {
  return (
    <Page>
      <div className="pt-10">
        <EmptyState
          icon={<MagnifyingGlassIcon />}
          title="No member with that handle"
          body="The handle may be misspelled, or the member is not available. Search by name or handle to find them."
          action={<SearchOpener>Search members</SearchOpener>}
        />
      </div>
    </Page>
  );
}
