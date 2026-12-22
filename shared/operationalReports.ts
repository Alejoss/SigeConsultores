export const REPORT_STATUS_LABELS = {
  draft: "Borrador",
  sent: "Enviado",
  received: "Recibido",
  in_attention: "En atención",
  resolved: "Resuelto",
} as const;

export type OperationalReportStatus = keyof typeof REPORT_STATUS_LABELS;
export type OperationalReportDate = Date | string | null;

export interface OperationalReportEvent {
  id: number;
  kind: string;
  note: string | null;
  actorName: string;
  attentionYear: number;
  createdAt: Date | string;
}

export interface OperationalReportFile {
  id: number;
  fileName: string;
  mimeType: string;
  url: string;
  kind: "request" | "evidence";
  createdAt: Date | string;
}

export interface OperationalReport {
  id: number;
  companyId: number;
  sourceProcessId: number;
  responsibleProcessId: number | null;
  clientKey: string;
  title: string;
  description: string;
  location: string;
  priority: "normal" | "urgent";
  status: OperationalReportStatus;
  originYear: number;
  originWorkspaceId: number | null;
  receivedAt: OperationalReportDate;
  receivedBy: string | null;
  resolvedAt: OperationalReportDate;
  resolvedYear: number | null;
  visitDate: OperationalReportDate;
  estimatedSolutionDate: OperationalReportDate;
  version: number;
  createdAt: Date | string;
  updatedAt: Date | string;
  sourceProcessName: string;
  responsibleProcessName: string | null;
  events: OperationalReportEvent[];
  files: OperationalReportFile[];
  canEditDraft: boolean;
  canAttend: boolean;
  readOnly: boolean;
}
