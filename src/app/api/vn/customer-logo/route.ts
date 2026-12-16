import { NextRequest, NextResponse } from "next/server";
import type { JobScanResult } from "@/lib/ingest/scanJobFolder";
import { customerLogo, deckLogo, isCombustion } from "@/lib/pdf/combustionStyle";
import { isFuelNozzleJob } from "@/lib/fuelNozzle/fnJob";
import { fnCustomerLogo, fnReportLogo } from "@/lib/fuelNozzle/fnRender";
import { removeCustomerLogo, saveCustomerLogo, savedCustomerLogo } from "@/lib/pdf/customerLogos";

type Body = { jobRoot?: string; metadata?: JobScanResult["metadata"]; action?: "get" | "save" | "remove"; image?: string };

/** The cover page's customer logo: what will print (get), a picture the tech rep picked for a new
 * customer (save), or taking that back off (remove). Answers with what prints afterwards. */
export async function POST(request: NextRequest) {
  const { jobRoot, metadata, action = "get", image } = (await request.json()) as Body;
  if (!jobRoot || !metadata) return NextResponse.json({ error: "jobRoot and metadata are required" }, { status: 400 });
  const scan = { jobRoot, metadata };
  const customer = metadata.customer ?? "";
  try {
    if (action === "save") await saveCustomerLogo(customer, image ?? "");
    if (action === "remove") await removeCustomerLogo(customer);
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
  const saved = await savedCustomerLogo(customer).catch(() => null);
  // Fuel nozzle covers carry the customer's logo too (fuelNozzle/fnRender.ts).
  if (await isFuelNozzleJob(jobRoot)) {
    return NextResponse.json({
      combustion: true,
      customer,
      logo: await fnCustomerLogo(scan).catch(() => null),
      added: Boolean(saved),
      fromReport: Boolean(await fnReportLogo(scan).catch(() => null)),
    });
  }
  return NextResponse.json({
    combustion: isCombustion(scan),
    customer,
    logo: await customerLogo(scan).catch(() => null),
    added: Boolean(saved),
    fromReport: Boolean(await deckLogo(scan).catch(() => null)),
  });
}
