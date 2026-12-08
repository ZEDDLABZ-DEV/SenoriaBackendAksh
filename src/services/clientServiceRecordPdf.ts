import PDFDocumentImport from "pdfkit";

const PDFDocument = PDFDocumentImport as unknown as new (
  options?: PDFKit.PDFDocumentOptions,
) => PDFKit.PDFDocument;

const PAGE_HEIGHT = 792;
const PAGE_WIDTH = 612;
const GRAY = "#808080";
const TASK_FIRST_BASELINE = 472;
const TASK_PITCH = 28;
const SIGNATURE_BASELINE = 188;

export interface ClientServiceRecordTask {
  label: string;
  completed: boolean;
}

export interface ClientServiceRecordForm {
  clientName: string;
  caregiverName: string;
  serviceDate: string;
  startTime: string;
  endTime: string;
  serviceType: string;
  tasks: ClientServiceRecordTask[];
  signatureName: string;
  signatureDate: string;
}

function taskBaselines(count: number): number[] {
  if (count === 0) {
    return [];
  }
  const lowest = SIGNATURE_BASELINE + 26;
  const pitch = count === 1 ? TASK_PITCH : Math.min(TASK_PITCH, (TASK_FIRST_BASELINE - lowest) / (count - 1));
  return Array.from({ length: count }, (_, index) => TASK_FIRST_BASELINE - index * pitch);
}

function drawText(
  doc: PDFKit.PDFDocument,
  text: string,
  x: number,
  baseline: number,
  font: string,
  size: number,
  color = "#000000",
): void {
  doc.fillColor(color).font(font).fontSize(size);
  doc.text(text, x, PAGE_HEIGHT - baseline, { lineBreak: false, baseline: "alphabetic" });
}

function drawBox(doc: PDFKit.PDFDocument, x: number, bottom: number, width: number, height: number): void {
  doc.save();
  doc.lineWidth(1).fillColor("#ffffff").strokeColor(GRAY);
  doc.rect(x, PAGE_HEIGHT - (bottom + height), width, height).fillAndStroke();
  doc.restore();
}

function drawField(
  doc: PDFKit.PDFDocument,
  value: string,
  x: number,
  baseline: number,
  width: number,
): void {
  if (!value) {
    return;
  }
  doc.save();
  doc.rect(x - 1, PAGE_HEIGHT - (baseline + 10), width, 16).clip();
  drawText(doc, value, x, baseline, "Helvetica", 12);
  doc.restore();
}

function drawSemiBold(doc: PDFKit.PDFDocument, text: string, baseline: number, size: number): void {
  doc.font("Helvetica").fontSize(size);
  const x = (PAGE_WIDTH - doc.widthOfString(text)) / 2;
  doc.save();
  doc.fillColor("#000000").strokeColor("#000000").lineWidth(0.45);
  doc.text(text, x, PAGE_HEIGHT - baseline, {
    lineBreak: false,
    baseline: "alphabetic",
    fill: true,
    stroke: true,
  });
  doc.restore();
}

function drawTaskLabel(doc: PDFKit.PDFDocument, text: string, baseline: number): void {
  doc.save();
  doc.rect(84, PAGE_HEIGHT - (baseline + 11), 480, 16).clip();
  drawText(doc, text, 85, baseline, "Helvetica", 9.5);
  doc.restore();
}

function drawCheckbox(doc: PDFKit.PDFDocument, bottom: number, checked: boolean): void {
  const x = 55;
  doc.save();
  doc.lineWidth(1).fillColor("#ffffff").strokeColor(GRAY);
  doc.rect(x, PAGE_HEIGHT - (bottom + 14), 14, 14).fill();
  doc.rect(x + 0.5, PAGE_HEIGHT - (bottom + 13.5), 13, 13).stroke();
  doc.restore();
  if (checked) {
    drawText(doc, "4", x + 1.924, bottom + 2.9381, "ZapfDingbats", 12);
  }
}

export function renderClientServiceRecord(form: ClientServiceRecordForm): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "LETTER", margin: 0 });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    drawBox(doc, 125.5, 662.5, 189, 19);
    drawBox(doc, 425.5, 662.5, 139, 19);
    drawBox(doc, 125.5, 620.5, 119, 19);
    drawBox(doc, 325.5, 620.5, 99, 19);
    drawBox(doc, 495.5, 620.5, 69, 19);
    drawBox(doc, 125.5, 578.5, 439, 19);
    drawBox(doc, 205.5, SIGNATURE_BASELINE - 34.5, 229, 19);
    drawBox(doc, 480.5, SIGNATURE_BASELINE - 34.5, 84, 19);

    drawText(doc, "SENORIA SENIORS", 221.985, 747, "Helvetica-Bold", 18);
    drawSemiBold(doc, "Health & Living Inc.", 724, 12);
    drawText(doc, "CLIENT SERVICE RECORD", 222.215, 704, "Helvetica-Bold", 13);
    drawText(doc, "Client Name:", 45, 667, "Helvetica-Bold", 9);
    drawText(doc, "Caregiver Name:", 335, 667, "Helvetica-Bold", 9);
    drawText(doc, "Date of Service:", 45, 625, "Helvetica-Bold", 9);
    drawText(doc, "Start Time:", 270, 625, "Helvetica-Bold", 9);
    drawText(doc, "End Time:", 445, 625, "Helvetica-Bold", 9);
    drawText(doc, "Service Type:", 45, 583, "Helvetica-Bold", 9);
    drawText(doc, "CARE TASK CHECKLIST", 45, 528, "Helvetica-Bold", 11);
    drawText(doc, "Completed", 55, 500, "Helvetica-Bold", 9);
    drawText(doc, "Task", 105, 500, "Helvetica-Bold", 9);

    const baselines = taskBaselines(form.tasks.length);
    form.tasks.forEach((task, index) => {
      const baseline = baselines[index] ?? TASK_FIRST_BASELINE;
      drawTaskLabel(doc, task.label, baseline);
      drawCheckbox(doc, baseline - 3, task.completed);
    });

    drawText(doc, "CAREGIVER SIGNATURE", 45, SIGNATURE_BASELINE, "Helvetica-Bold", 11);
    drawText(doc, "Caregiver Signature / Typed Name:", 45, SIGNATURE_BASELINE - 30, "Helvetica-Bold", 9);
    drawText(doc, "Date:", 450, SIGNATURE_BASELINE - 30, "Helvetica-Bold", 9);
    drawText(
      doc,
      "Please check each task that was completed during the visit.",
      200.396,
      45,
      "Helvetica",
      8,
      GRAY,
    );
    drawText(
      doc,
      "Senoria Seniors | CDHCI Client Service Record | Confidential Client Record",
      172.104,
      30,
      "Helvetica",
      8,
      GRAY,
    );

    drawField(doc, form.clientName, 127, 667.548, 186);
    drawField(doc, form.caregiverName, 427, 667.548, 136);
    drawField(doc, form.serviceDate, 127, 625.548, 116);
    drawField(doc, form.startTime, 327, 625.548, 96);
    drawField(doc, form.endTime, 497, 625.548, 66);
    drawField(doc, form.serviceType, 127, 583.548, 436);
    drawField(doc, form.signatureName, 207, SIGNATURE_BASELINE - 29.452, 226);
    drawField(doc, form.signatureDate, 482, SIGNATURE_BASELINE - 29.452, 81);

    doc.end();
  });
}
