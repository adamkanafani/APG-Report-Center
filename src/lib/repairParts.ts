// The parts on the Repair screen, one button each. Each opens the builder made for it, with
// "?part=<slug>" so the builder's header names the part the tech rep picked ("Compressor
// Diaphragms", not "Vanes & Nozzles") -- see usePartName.

export const VANES_NOZZLES_HREF = "/parts/vanes-nozzles";
export const BUCKETS_BLADES_HREF = "/parts/buckets-blades";

export type RepairPart = {
  slug: string;
  name: string;
  covers: string;
  builder: string;
  /** Line drawing of the part, in public/repair-icons. */
  icon: string;
  /** Heading the button sits under on the Repair screen. */
  group: "Turbine & Compressor" | "Combustion";
};

export const REPAIR_PARTS: RepairPart[] = [
  { slug: "nozzles", name: "Nozzles", covers: "Turbine nozzles, every stage", builder: VANES_NOZZLES_HREF, group: "Turbine & Compressor", icon: "/repair-icons/nozzles.svg" },
  { slug: "vanes", name: "Vanes", covers: "Turbine vanes, every row", builder: VANES_NOZZLES_HREF, group: "Turbine & Compressor", icon: "/repair-icons/vanes.svg" },
  { slug: "buckets", name: "Buckets", covers: "Turbine buckets", builder: BUCKETS_BLADES_HREF, group: "Turbine & Compressor", icon: "/repair-icons/buckets.svg" },
  { slug: "blades", name: "Blades", covers: "Compressor blades", builder: BUCKETS_BLADES_HREF, group: "Turbine & Compressor", icon: "/repair-icons/blades.svg" },
  { slug: "compressor-diaphragms", name: "Compressor Diaphragms", covers: "Diaphragms, stators and seal holders", builder: VANES_NOZZLES_HREF, group: "Turbine & Compressor", icon: "/repair-icons/diaphragms.svg" },
  { slug: "blade-rings", name: "Blade Rings", covers: "Blade rings and ring segments", builder: VANES_NOZZLES_HREF, group: "Turbine & Compressor", icon: "/repair-icons/blade-rings.svg" },
  { slug: "isos-air-seals", name: "ISOs & Air Seals", covers: "Isolation segments and seal housings", builder: VANES_NOZZLES_HREF, group: "Turbine & Compressor", icon: "/repair-icons/isos.svg" },
  { slug: "support-rings-carriers", name: "Support Rings & Carriers", covers: "Inner support rings and vane carriers", builder: VANES_NOZZLES_HREF, group: "Turbine & Compressor", icon: "/repair-icons/support.svg" },
  // Combustion (Farrell): the same Incoming / Final deck layout as Vanes & Nozzles -- cover,
  // Engineering Summary, Repairs Recommended / Completed, Serial Number List, NDT, Dimensional
  // Sheets, Airflow, Photographs -- so the same builder drafts them from the last report of the part.
  { slug: "transition-pieces", name: "Transition Pieces", covers: "GE and Westinghouse transition pieces", builder: VANES_NOZZLES_HREF, group: "Combustion", icon: "/repair-icons/transition-pieces.svg" },
  { slug: "combustion-liners", name: "Combustion Liners", covers: "Standard, DLN and MNQC liners", builder: VANES_NOZZLES_HREF, group: "Combustion", icon: "/repair-icons/combustion-liners.svg" },
  { slug: "combustion-caps", name: "Combustion Caps", covers: "Caps and cap assemblies", builder: VANES_NOZZLES_HREF, group: "Combustion", icon: "/repair-icons/combustion-caps.svg" },
  { slug: "flow-sleeves", name: "Flow Sleeves", covers: "Flow sleeves", builder: VANES_NOZZLES_HREF, group: "Combustion", icon: "/repair-icons/flow-sleeves.svg" },
  { slug: "bullhorn-brackets", name: "Bullhorn Brackets", covers: "Bullhorn brackets", builder: VANES_NOZZLES_HREF, group: "Combustion", icon: "/repair-icons/bullhorn-brackets.svg" },
  { slug: "crossfire-tubes", name: "Crossfire Tubes", covers: "Crossfire tubes and retainers", builder: VANES_NOZZLES_HREF, group: "Combustion", icon: "/repair-icons/crossfire-tubes.svg" },
  // Fuel nozzles (Nexgen -- Advanced Fuel Systems, J:\Jobs-Shop): their own Word report format,
  // drafted from the last report of the same nozzle and printed the same way (lib/fuelNozzle).
  { slug: "fuel-nozzles", name: "Fuel Nozzles", covers: "Nexgen fuel nozzles, end covers and support housings", builder: VANES_NOZZLES_HREF, group: "Combustion", icon: "/repair-icons/fuel-nozzles.svg" },
  { slug: "baskets-flame-tubes", name: "Baskets & Flame Tubes", covers: "Westinghouse baskets, V84 flame tubes and mixing chambers", builder: VANES_NOZZLES_HREF, group: "Combustion", icon: "/repair-icons/baskets.svg" },
];

export const repairPartHref = (p: RepairPart) => `${p.builder}?part=${p.slug}`;
