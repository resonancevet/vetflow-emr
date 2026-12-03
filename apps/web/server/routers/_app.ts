import { createRouter } from "../trpc";
import { authRouter } from "./auth";
import { clientsRouter } from "./clients";
import { patientsRouter } from "./patients";
import { appointmentsRouter } from "./appointments";
import { recordsRouter } from "./records";
import { billingRouter } from "./billing";
import { dashboardRouter } from "./dashboard";
import { whiteboardRouter } from "./whiteboard";
import { reportsRouter } from "./reports";
import { portalRouter } from "./portal";
import { intakeRouter } from "./intake";
import { settingsRouter } from "./settings";
import { communicationsRouter } from "./communications";
import { inventoryRouter } from "./inventory";
import { dataRouter } from "./data";
import { aiRouter } from "./ai";
import { webhooksRouter } from "./webhooks";
import { notificationsRouter } from "./notifications";
import { templatesRouter } from "./templates";
import { controlledSubstancesRouter } from "./controlled-substances";
import { insuranceRouter } from "./insurance";
import { patientAlertsRouter } from "./patient-alerts";
import { clientAlertsRouter } from "./client-alerts";
import { clientAccountHoldersRouter } from "./client-account-holders";
import { auditRouter } from "./audit";
import { complianceRouter } from "./compliance";
import { inventoryKitsRouter } from "./inventory-kits";
import { servicePackagesRouter } from "./service-packages";
import { quickbooksRouter } from "./quickbooks";
import { visitChecklistsRouter } from "./visit-checklists";
import { staffRemindersRouter } from "./staff-reminders";

export const appRouter = createRouter({
  auth: authRouter,
  clients: clientsRouter,
  clientAccountHolders: clientAccountHoldersRouter,
  patients: patientsRouter,
  appointments: appointmentsRouter,
  records: recordsRouter,
  billing: billingRouter,
  dashboard: dashboardRouter,
  whiteboard: whiteboardRouter,
  reports: reportsRouter,
  portal: portalRouter,
  intake: intakeRouter,
  settings: settingsRouter,
  communications: communicationsRouter,
  inventory: inventoryRouter,
  data: dataRouter,
  ai: aiRouter,
  webhooks: webhooksRouter,
  notifications: notificationsRouter,
  templates: templatesRouter,
  controlledSubstances: controlledSubstancesRouter,
  insurance: insuranceRouter,
  patientAlerts: patientAlertsRouter,
  clientAlerts: clientAlertsRouter,
  audit: auditRouter,
  compliance: complianceRouter,
  inventoryKits: inventoryKitsRouter,
  servicePackages: servicePackagesRouter,
  quickbooks: quickbooksRouter,
  visitChecklists: visitChecklistsRouter,
  staffReminders: staffRemindersRouter,
});

export type AppRouter = typeof appRouter;
