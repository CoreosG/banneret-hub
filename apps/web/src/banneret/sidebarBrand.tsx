import { createContext, use, type ComponentType } from "react";
import { useGT } from "gt-react";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";

type BrandProps = { onBackdrop: boolean };
type BrandSlotProps = BrandProps & { Mark: ComponentType<BrandProps> };
export const WorkspaceBrandEnabled = createContext(false);

export function useSidebarBrand(
  Fallback: ComponentType<BrandProps>,
  Mark: ComponentType<BrandProps>,
  onBackdrop: boolean,
) {
  return use(WorkspaceBrandEnabled) ? (
    <Brand Mark={Mark} onBackdrop={onBackdrop} />
  ) : (
    <Fallback onBackdrop={onBackdrop} />
  );
}

function Brand({ onBackdrop, Mark }: BrandSlotProps) {
  const gt = useGT();
  return (
    <WorkspaceSwitcher homeLabel={gt("T3 Code home")} onBackdrop={onBackdrop}>
      <Mark onBackdrop={onBackdrop} />
    </WorkspaceSwitcher>
  );
}
