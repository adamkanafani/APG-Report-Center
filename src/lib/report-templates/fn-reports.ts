import type { ReportTemplate, SectionConfig, SourceMatchRule } from "./types";

// Fuel nozzle reports (Nexgen -- Advanced Fuel Systems, J:\Jobs-Shop), in the order their Word
// reports run -- Pelican Power 20277 (7EA DLN1 primaries), Duke Mill Creek 20820 (secondaries),
// Calpine 20568 (7FA), 20571 (W501F support housings), Dow Seadrift 21004 (6B):
//   cover (Nexgen + customer logos, the nozzle, the site, the report, one photo)
//   "Inspection Report" / "Repair Report" page: job details table + the letter
//   Inspection Scope of Work -> Inspection Summary -> Recommended (Repair) Scope of Work
//   the forms, one to a page under their own heading (ID, flow test, gas tips, pressure test, NDT...)
//   the Repair Report's final forms (final dimensions, final NDE, final flow test)
//   Photos, six to a page
// Section ids are shared by both reports, so the Repair Report starts from what the Inspection
// Report said (job state is per job folder) -- the way theirs repeat the inspection text.

const OPS = /^1-Operations$/i;

/** Their forms: the NAFS-* sheets (also under the job number: "20354 NAFS-7EA-PFN-0101 Gas Tip.xlsx"), the flow test and NDT workbooks, the ID sheets. Not the router,
 * the contract review, the green card, trackers or pricing. */
const FORM = /^(?:\d{4,6}[\s_-]+)?NAFS-|flow\s*test|assembly\s*flow|\bNDT\b|\bID\b|identification|run-?out|leak\s*test|pressure\s*test|dimension/i;
const NOT_A_FORM = /router|tracker|green\s*card|CRF|contract\s*review|pricing|check\s*list|serial\s*numbers|quote|^po\b|^~|copy of/i;

const INCOMING_FORMS: SourceMatchRule[] = [
  { kind: "filenamePattern", pattern: FORM, excludePattern: new RegExp(`${NOT_A_FORM.source}|final`, "i"), folder: OPS, requiredExtensions: [".xlsx", ".xlsm"] },
];
// The final-stage copies ("NAFS-NDT-0100 NDT Final.xlsx", "Fuel Nozzle ID - Final.xlsx") and the
// flow test workbook, whose "Final Report" sheet is the final flow test.
const FINAL_FORMS: SourceMatchRule[] = [
  { kind: "filenamePattern", pattern: /final|flow\s*test|assembly\s*flow|\bNDT\b/i, excludePattern: NOT_A_FORM, folder: OPS, requiredExtensions: [".xlsx", ".xlsm"] },
];
const PHOTOS: SourceMatchRule[] = [{ kind: "folderPattern", pattern: /^3-Pics/i, fileExtensions: [".jpg", ".jpeg", ".png"] }];

const cover: SectionConfig = { id: "cover", title: "Title / Cover", sourceRules: [{ kind: "jobMetadata" }], generation: "template", automationConfidence: "high" };
const coverPhoto: SectionConfig = { id: "coverPhoto", title: "Cover Photo", sourceRules: PHOTOS, generation: "llm-vision-select", automationConfidence: "medium" };
const narrative = (id: string, title: string): SectionConfig => ({
  id,
  title,
  sourceRules: [{ kind: "jobMetadata" }],
  generation: "llm-narrative",
  automationConfidence: "medium",
  alwaysReview: true,
});
const incomingData: SectionConfig = {
  id: "incomingData",
  title: "Inspection Data",
  aliases: ["Identification", "Incoming Flow Test", "Pressure Test", "NDE Inspection"],
  sourceRules: INCOMING_FORMS,
  generation: "attach-multi",
  automationConfidence: "medium",
  // Listed but not ticked: the in-process sheets (tip OD refurbish, air cone) and the NDT sheets
  // -- 20277's reports leave the incoming NAFS NDT sheet out, and its APG "NDT REPORT" is the
  // Repair Report's Final NDE.
  preselectPattern: /^(?!.*\bNDT\b)(?!.*(refurbish|air\s*cone))/i,
};
const photos: SectionConfig = { id: "photoSet", title: "Photos", sourceRules: PHOTOS, generation: "llm-vision-select", automationConfidence: "medium" };

export const fnIaTemplate: ReportTemplate = {
  reportType: "Inspection Report",
  format: "fn",
  sections: [
    cover,
    coverPhoto,
    narrative("fnAbstract", "Inspection Report"),
    narrative("fnScope", "Inspection Scope of Work"),
    narrative("fnFindings", "Inspection Summary"),
    narrative("fnRecommendations", "Recommended Scope of Work"),
    incomingData,
    photos,
  ],
};

export const fnFinalTemplate: ReportTemplate = {
  reportType: "Repair Report",
  format: "fn",
  sections: [
    cover,
    coverPhoto,
    narrative("fnAbstractFinal", "Repair Report"),
    narrative("fnScope", "Inspection Scope of Work"),
    narrative("fnFindings", "Inspection Summary"),
    narrative("fnRecommendations", "Repair Scope of Work"),
    incomingData,
    {
      id: "finalData",
      title: "Final Test Results",
      aliases: ["Final Flow Test", "Final NDE Inspection", "Final Dimensional Inspection"],
      sourceRules: FINAL_FORMS,
      generation: "attach-multi",
      // The final copies, the flow test's final sheet, and the APG NDT report (not the NAFS NDT sheet).
      preselectPattern: /final|flow|^NDT\s*REPORT/i,
      automationConfidence: "medium",
    },
    photos,
  ],
};

/** The stage a form prints for: which sheet of a workbook holding both ("Incoming Report" and
 * "Final Report" in the flow test workbooks). */
export function fnStageOf(sectionId: string): "incoming" | "final" {
  return sectionId === "finalData" ? "final" : "incoming";
}
