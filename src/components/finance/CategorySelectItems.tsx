import { useMemo } from "react";
import { SelectGroup, SelectItem, SelectLabel } from "@/components/ui/select";
import { useFinanceStore } from "@/lib/finance-store";

/**
 * Grouped category options for a shadcn <Select>. Renders each category group
 * (Home, Everyday, Transportation…) as a labelled section with its
 * subcategories underneath — matching how the Budget page groups them — so a
 * long flat list of leaves is scannable. Drop it inside a <SelectContent>.
 *
 * `leading` lets a caller inject a fixed option (e.g. "— keep current —") above
 * the groups. `exclude` hides specific leaves.
 */
export function CategorySelectItems({
  leading, exclude,
}: { leading?: React.ReactNode; exclude?: (name: string) => boolean }) {
  const categoryTree = useFinanceStore((s) => s.categoryTree);
  const categories = useFinanceStore((s) => s.categories);

  const groups = useMemo(() => {
    if (categoryTree.length) {
      return categoryTree
        .map((g) => ({ group: g.group, subcategories: g.subcategories.filter((c) => !exclude?.(c)) }))
        .filter((g) => g.subcategories.length > 0);
    }
    // Fallback: no tree yet → one flat group.
    return [{ group: "Categories", subcategories: categories.filter((c) => !exclude?.(c)) }];
  }, [categoryTree, categories, exclude]);

  return (
    <>
      {leading}
      {groups.map((g) => (
        <SelectGroup key={g.group}>
          <SelectLabel className="text-[10px] uppercase tracking-[0.14em] text-muted-foreground">{g.group}</SelectLabel>
          {g.subcategories.map((c) => (
            <SelectItem key={c} value={c}>{c}</SelectItem>
          ))}
        </SelectGroup>
      ))}
    </>
  );
}
