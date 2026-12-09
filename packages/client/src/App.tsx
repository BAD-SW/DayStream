import { Routes, Route, Navigate, useParams } from 'react-router-dom';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ProtectedRoute } from './components/ProtectedRoute';
import { BookingsHome } from './components/BookingsHome';
import { AdminLayout } from './components/AdminLayout';
import { Login } from './pages/Login';
import { ForgotPassword } from './pages/ForgotPassword';
import { ResetPassword } from './pages/ResetPassword';
import { PersonalDataDownload } from './pages/PersonalDataDownload';
import { PublicForm } from './pages/PublicForm';
import { Kiosk } from './pages/Kiosk';
import { PhoneCheckIn } from './pages/PhoneCheckIn';
import { EventOffer } from './pages/EventOffer';
import { Profile } from './pages/Profile';
import { AdminDashboard } from './pages/AdminDashboard';
import { Tenants } from './pages/Tenants';
import { AdminConfig } from './pages/AdminConfig';
import { SystemReports } from './pages/SystemReports';
import { SystemReportRunner } from './pages/reports/SystemReportRunner';
import { SystemProcesses } from './pages/SystemProcesses';
import { TenantReportsHub } from './pages/TenantReportsHub';
import { TenantReportRunner } from './pages/reports/TenantReportRunner';
import { TenantProcesses } from './pages/TenantProcesses';
import { AdminUsers } from './pages/AdminUsers';
import { AuditLog } from './pages/AuditLog';
import { QueryEditorPage } from './pages/QueryEditorPage';
import { PersonaDashboard } from './design-system/components/dashboard/PersonaDashboard';
import { TenantBusinesses } from './pages/TenantBusinesses';
import { TenantSettings } from './pages/TenantSettings';
import { TenantBilling } from './pages/TenantBilling';
import { TenantReports } from './pages/TenantReports';
import { TenantUsers } from './pages/TenantUsers';
import { Prospects } from './pages/Prospects';
import { CoverageMap } from './pages/CoverageMap';
import { ProspectCategories } from './pages/ProspectCategories';
import { Customers } from './pages/Customers';
import { CustomerCreate } from './pages/CustomerCreate';
import { CustomerDetail } from './pages/CustomerDetail';
import { Segments } from './pages/Segments';
import { Services } from './pages/Services';
import { ServiceDetail } from './pages/ServiceDetail';
import { MerchandiseDetail } from './pages/MerchandiseDetail';
import { ServiceCategories } from './pages/ServiceCategories';
import { Bookings } from './pages/Bookings';
import { BookingCalendar } from './pages/BookingCalendar';
import { Checkout as CheckoutPage } from './pages/Checkout';
import { Orders } from './pages/Orders';
import { Receipt } from './pages/Receipt';
import { BookingFlow } from './pages/BookingFlow';
import { Schedule } from './pages/Schedule';
import { Clock } from './pages/Clock';
import { ClockAdmin } from './pages/ClockAdmin';
import { MyHours } from './pages/MyHours';
import { AppointmentPage } from './pages/AppointmentPage';
import { Memberships } from './pages/Memberships';
import { MembershipDetail } from './pages/MembershipDetail';
import { PromotionDetail } from './pages/PromotionDetail';
import { PackageDetail } from './pages/PackageDetail';
import { MembershipPlans } from './pages/MembershipPlans';
import { PricingRules } from './pages/PricingRules';
import { DiscountCodes } from './pages/DiscountCodes';
import { Payments } from './pages/Payments';
import { GiftCards } from './pages/GiftCards';
import { Payroll } from './pages/Payroll';
import { AccountsPayable } from './pages/AccountsPayable';
import { PurchaseOrderPage } from './pages/purchase-orders/PurchaseOrderPage';
import { Staff } from './pages/Staff';
import { Business } from './pages/Business';
import { StaffCreate } from './pages/StaffCreate';
import { StaffDetail } from './pages/StaffDetail';
import { StaffLeave } from './pages/StaffLeave';
import { StaffCalendar } from './pages/StaffCalendar';
import { Resources } from './pages/Resources';
import { ResourceDetail } from './pages/ResourceDetail';
import { ResourceCreate } from './pages/ResourceCreate';
import { ResourceCalendar } from './pages/ResourceCalendar';
import { CustomerEvents } from './pages/CustomerEvents';
import { CustomerEventDetail } from './pages/CustomerEventDetail';
import { useContextManager } from './context/ContextManager';
import { EventPage } from './pages/EventPage';
import { Campaigns } from './pages/Campaigns';
import { CampaignTemplateEditor } from './pages/CampaignTemplateEditor';
import { CampaignEditor } from './pages/CampaignEditor';
import { CampaignPreferences } from './pages/CampaignPreferences';
import { PeopleLeads } from './pages/PeopleLeads';
import { Inbox } from './pages/Inbox';
import { CustomerMessages } from './pages/CustomerMessages';
import { Reports } from './pages/Reports';
import { ReportView } from './pages/ReportView';
import { ReportRunner } from './pages/reports/ReportRunner';
import { ScheduledReports } from './pages/ScheduledReports';
import { CMS } from './pages/CMS';
import { CMSBlog } from './pages/CMSBlog';
import { CMSMedia } from './pages/CMSMedia';
import { CMSPageEditor } from './pages/CMSPageEditor';
import { Integrations } from './pages/Integrations';
import { Community } from './pages/Community';
import { BusinessSettings } from './pages/BusinessSettings';
import { Locations } from './pages/Locations';
import { LocationDetail } from './pages/LocationDetail';
import { LocationCreate } from './pages/LocationCreate';
import { BookingWidget } from './pages/BookingWidget';

/** One address, two screens: the customer's own view, or the staff screen. */
function ForPersona({ customer, staff }: { customer: JSX.Element; staff: JSX.Element }) {
  return useContextManager().persona === 'customer' ? customer : staff;
}

/** A staff member's old /events/:id address opens the event's window in Bookings. */
function ToEventWindow() {
  const { id } = useParams<{ id: string }>();
  return <Navigate to={`/bookings/events/${id}`} replace />;
}

export function App() {
  return (
    <ErrorBoundary>
      <Routes>
        {/* Public routes */}
        <Route path="/login" element={<Login />} />
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="/personal-data" element={<PersonalDataDownload />} />
        <Route path="/forms/:token" element={<PublicForm />} />
        {/* Self check-in, no login (spec 51): the front-desk kiosk and a customer's own phone */}
        <Route path="/kiosk" element={<Kiosk />} />
        <Route path="/check-in/:code" element={<PhoneCheckIn />} />
      {/* Accept a waiting-list offer from its personal link: no login (spec 51, gap 6, part 5b-2). */}
      <Route path="/event-offer/:code" element={<EventOffer />} />
        {/* A customer's campaign preferences, from an unsubscribe link (Phase 43): no login. */}
        <Route path="/preferences/:token" element={<CampaignPreferences />} />

        {/* Embeddable booking widget (spec 38) — standalone, no admin chrome, no auth gate */}
        <Route path="/booking-widget" element={<BookingWidget />} />

        {/* Main dashboard — persona-based */}
        <Route path="/dashboard" element={<ProtectedRoute><PersonaDashboard /></ProtectedRoute>} />

        {/* Protected app routes */}
        <Route path="/profile" element={<ProtectedRoute><Profile /></ProtectedRoute>} />

        {/* Customers */}
        <Route path="/customers" element={<ProtectedRoute><Customers /></ProtectedRoute>} />
        <Route path="/customers/new" element={<ProtectedRoute><CustomerCreate /></ProtectedRoute>} />
        {/* Data migration moved under Business Setup (spec 50). Keep the old path working. */}
        <Route path="/customers/import" element={<Navigate to="/business?tab=migration" replace />} />
        <Route path="/customers/segments" element={<ProtectedRoute><Segments /></ProtectedRoute>} />
        <Route path="/customers/leads" element={<ProtectedRoute><PeopleLeads /></ProtectedRoute>} />
        <Route path="/customers/:id" element={<ProtectedRoute><CustomerDetail /></ProtectedRoute>} />

        {/* Offerings (Phase 28) */}
        <Route path="/offers" element={<ProtectedRoute><Services /></ProtectedRoute>} />
        <Route path="/offers/categories" element={<ProtectedRoute><ServiceCategories /></ProtectedRoute>} />
        <Route path="/offers/merchandise/:id" element={<ProtectedRoute><MerchandiseDetail /></ProtectedRoute>} />
        <Route path="/offers/memberships/:id" element={<ProtectedRoute><MembershipDetail /></ProtectedRoute>} />
        <Route path="/offers/promotions/:id" element={<ProtectedRoute><PromotionDetail /></ProtectedRoute>} />
        <Route path="/offers/packages/:id" element={<ProtectedRoute><PackageDetail /></ProtectedRoute>} />
        <Route path="/offers/services/:id" element={<ProtectedRoute><ServiceDetail /></ProtectedRoute>} />

        {/* Legacy service routes (redirect-compatible) */}
        <Route path="/services" element={<ProtectedRoute><Services /></ProtectedRoute>} />
        <Route path="/services/categories" element={<ProtectedRoute><ServiceCategories /></ProtectedRoute>} />
        <Route path="/services/:id" element={<ProtectedRoute><ServiceDetail /></ProtectedRoute>} />

        {/* Bookings */}
        {/* Bookings/Orders: staff get the calendar or the list with the Waiting list, as the business
            (Settings > System) or their own staff profile chooses; customers keep their list */}
        <Route path="/bookings" element={<ProtectedRoute><ForPersona customer={<Bookings />} staff={<BookingsHome />} /></ProtectedRoute>} />
        <Route path="/bookings/list" element={<ProtectedRoute><Bookings /></ProtectedRoute>} />
        <Route path="/bookings/new" element={<ProtectedRoute><AppointmentPage mode="new" /></ProtectedRoute>} />
        <Route path="/bookings/events/new" element={<ProtectedRoute><EventPage mode="new" /></ProtectedRoute>} />
        <Route path="/bookings/events/:id" element={<ProtectedRoute><EventPage mode="edit" /></ProtectedRoute>} />
        <Route path="/bookings/:id/edit" element={<ProtectedRoute><AppointmentPage mode="edit" /></ProtectedRoute>} />
        <Route path="/bookings/calendar" element={<ProtectedRoute><BookingCalendar /></ProtectedRoute>} />
        <Route path="/checkout" element={<ProtectedRoute><CheckoutPage /></ProtectedRoute>} />
        <Route path="/orders" element={<ProtectedRoute><Orders /></ProtectedRoute>} />
        <Route path="/receipt/:id" element={<ProtectedRoute><Receipt /></ProtectedRoute>} />
        <Route path="/book/:serviceSlug" element={<ProtectedRoute><BookingFlow /></ProtectedRoute>} />

        {/* Schedule */}
        <Route path="/schedule" element={<ProtectedRoute><Schedule /></ProtectedRoute>} />

        {/* Time Clock (shared screen — PIN-authenticated) */}
        <Route path="/clock" element={<ProtectedRoute><Clock /></ProtectedRoute>} />
        <Route path="/clock/admin" element={<ProtectedRoute><ClockAdmin /></ProtectedRoute>} />
        <Route path="/clock/mine" element={<ProtectedRoute><MyHours /></ProtectedRoute>} />

        {/* Memberships */}
        <Route path="/memberships" element={<ProtectedRoute><Memberships /></ProtectedRoute>} />
        <Route path="/memberships/plans" element={<ProtectedRoute><MembershipPlans /></ProtectedRoute>} />
        <Route path="/memberships/:id" element={<ProtectedRoute><MembershipDetail /></ProtectedRoute>} />

        {/* Pricing */}
        <Route path="/pricing" element={<ProtectedRoute><PricingRules /></ProtectedRoute>} />
        <Route path="/pricing/rules" element={<ProtectedRoute><PricingRules /></ProtectedRoute>} />
        <Route path="/pricing/codes" element={<ProtectedRoute><DiscountCodes /></ProtectedRoute>} />

        {/* Payments */}
        <Route path="/payments" element={<ProtectedRoute><Payments /></ProtectedRoute>} />
        <Route path="/gift-cards" element={<ProtectedRoute><GiftCards /></ProtectedRoute>} />

        {/* Payroll & AP */}
        <Route path="/payroll" element={<ProtectedRoute><Payroll /></ProtectedRoute>} />
        <Route path="/accounting" element={<ProtectedRoute><AccountsPayable /></ProtectedRoute>} />
        <Route path="/accounting/purchase-orders/:id" element={<ProtectedRoute><PurchaseOrderPage /></ProtectedRoute>} />
        <Route path="/ap" element={<ProtectedRoute><AccountsPayable /></ProtectedRoute>} />

        {/* Business (Staff, Resources, Locations) */}
        <Route path="/business" element={<ProtectedRoute><Business /></ProtectedRoute>} />

        {/* Staff Management */}
        <Route path="/staff" element={<ProtectedRoute><Staff /></ProtectedRoute>} />
        <Route path="/staff/new" element={<ProtectedRoute><StaffCreate /></ProtectedRoute>} />
        <Route path="/staff/leave" element={<ProtectedRoute><StaffLeave /></ProtectedRoute>} />
        <Route path="/staff/calendar" element={<ProtectedRoute><StaffCalendar /></ProtectedRoute>} />
        <Route path="/staff/:id" element={<ProtectedRoute><StaffDetail /></ProtectedRoute>} />

        {/* Resource Management */}
        <Route path="/resources" element={<ProtectedRoute><Resources /></ProtectedRoute>} />
        <Route path="/resources/new" element={<ProtectedRoute><ResourceCreate /></ProtectedRoute>} />
        <Route path="/resources/calendar" element={<ProtectedRoute><ResourceCalendar /></ProtectedRoute>} />
        <Route path="/resources/:id" element={<ProtectedRoute><ResourceDetail /></ProtectedRoute>} />

        {/* Events & Workshops */}
        {/* A customer sees the organisation's events and their own registrations (THE-20). Staff run events from the Bookings calendar (spec 51, gap 6), so their old addresses lead there. */}
        <Route path="/events" element={<ProtectedRoute><ForPersona customer={<CustomerEvents />} staff={<Navigate to="/bookings/calendar" replace />} /></ProtectedRoute>} />
        <Route path="/events/:id" element={<ProtectedRoute><ForPersona customer={<CustomerEventDetail />} staff={<ToEventWindow />} /></ProtectedRoute>} />


        {/* Campaigns (Phase 43; Marketing renamed). Old addresses lead there; Leads moved to People. */}
        <Route path="/campaigns" element={<ProtectedRoute><Campaigns /></ProtectedRoute>} />
        <Route path="/campaigns/templates/:id" element={<ProtectedRoute><CampaignTemplateEditor /></ProtectedRoute>} />
        <Route path="/campaigns/:id" element={<ProtectedRoute><CampaignEditor /></ProtectedRoute>} />
        <Route path="/marketing" element={<Navigate to="/campaigns" replace />} />
        <Route path="/marketing/*" element={<Navigate to="/campaigns" replace />} />
        <Route path="/inbox" element={<ProtectedRoute><Inbox /></ProtectedRoute>} />
        <Route path="/messages" element={<ProtectedRoute><CustomerMessages /></ProtectedRoute>} />

        {/* Reports */}
        <Route path="/reports" element={<ProtectedRoute><Reports /></ProtectedRoute>} />
        <Route path="/reports/run/:reportId" element={<ProtectedRoute><ReportRunner /></ProtectedRoute>} />
        <Route path="/reports/revenue" element={<ProtectedRoute><ReportView /></ProtectedRoute>} />
        <Route path="/reports/bookings" element={<ProtectedRoute><ReportView /></ProtectedRoute>} />
        <Route path="/reports/memberships" element={<ProtectedRoute><ReportView /></ProtectedRoute>} />
        <Route path="/reports/staff" element={<ProtectedRoute><ReportView /></ProtectedRoute>} />
        <Route path="/reports/customers" element={<ProtectedRoute><ReportView /></ProtectedRoute>} />
        <Route path="/reports/financial" element={<ProtectedRoute><ReportView /></ProtectedRoute>} />
        <Route path="/reports/scheduled" element={<ProtectedRoute><ScheduledReports /></ProtectedRoute>} />

        {/* CMS */}
        <Route path="/cms" element={<ProtectedRoute><CMS /></ProtectedRoute>} />
        <Route path="/cms/blog" element={<ProtectedRoute><CMSBlog /></ProtectedRoute>} />
        <Route path="/cms/media" element={<ProtectedRoute><CMSMedia /></ProtectedRoute>} />
        <Route path="/cms/pages/:id" element={<ProtectedRoute><CMSPageEditor /></ProtectedRoute>} />

        {/* Integrations */}
        <Route path="/integrations" element={<ProtectedRoute><Integrations /></ProtectedRoute>} />

        {/* Business Settings */}
        <Route path="/settings" element={<ProtectedRoute><BusinessSettings /></ProtectedRoute>} />
        <Route path="/settings/locations" element={<ProtectedRoute><Locations /></ProtectedRoute>} />
        <Route path="/settings/locations/new" element={<ProtectedRoute><LocationCreate /></ProtectedRoute>} />
        <Route path="/settings/locations/:id" element={<ProtectedRoute><LocationDetail /></ProtectedRoute>} />

        {/* Community */}
        <Route path="/community" element={<ProtectedRoute><Community /></ProtectedRoute>} />

        {/* Query Editor — restricted to system_admin and tenant_owner */}
        <Route
          path="/query-editor"
          element={
            <ProtectedRoute requiredRole="Manager" layout="none">
              <AdminLayout><QueryEditorPage /></AdminLayout>
            </ProtectedRoute>
          }
        />

        {/* Admin routes */}
        <Route
          path="/admin"
          element={
            <ProtectedRoute requiredRole="Manager" layout="none">
              <AdminLayout><AdminDashboard /></AdminLayout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/tenants"
          element={
            <ProtectedRoute requiredRole="Manager" layout="none">
              <AdminLayout><Tenants /></AdminLayout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/config"
          element={
            <ProtectedRoute requiredRole="Manager" layout="none">
              <AdminLayout><AdminConfig /></AdminLayout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/system-reports"
          element={
            <ProtectedRoute requiredRole="Manager" layout="none">
              <AdminLayout><SystemReports /></AdminLayout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/system-reports/run/:reportId"
          element={
            <ProtectedRoute requiredRole="Manager" layout="none">
              <AdminLayout><SystemReportRunner /></AdminLayout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/processes"
          element={
            <ProtectedRoute requiredRole="Manager" layout="none">
              <AdminLayout><SystemProcesses /></AdminLayout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/tenant-reports"
          element={
            <ProtectedRoute requiredRole="Manager" layout="none">
              <AdminLayout><TenantReportsHub /></AdminLayout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/tenant-reports/run/:reportId"
          element={
            <ProtectedRoute requiredRole="Manager" layout="none">
              <AdminLayout><TenantReportRunner /></AdminLayout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/tenant-processes"
          element={
            <ProtectedRoute requiredRole="Manager" layout="none">
              <AdminLayout><TenantProcesses /></AdminLayout>
            </ProtectedRoute>
          }
        />

        <Route
          path="/admin/audit-log"
          element={
            <ProtectedRoute requiredRole="Manager" layout="none">
              <AdminLayout><AuditLog /></AdminLayout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/users"
          element={
            <ProtectedRoute requiredRole="Manager" layout="none">
              <AdminLayout><AdminUsers /></AdminLayout>
            </ProtectedRoute>
          }
        />

        {/* Tenant routes */}
        <Route
          path="/admin/businesses"
          element={
            <ProtectedRoute requiredRole="Manager" layout="none">
              <AdminLayout><TenantBusinesses /></AdminLayout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/tenant-settings"
          element={
            <ProtectedRoute requiredRole="Manager" layout="none">
              <AdminLayout><TenantSettings /></AdminLayout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/tenant-users"
          element={
            <ProtectedRoute requiredRole="Manager" layout="none">
              <AdminLayout><TenantUsers /></AdminLayout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/billing"
          element={
            <ProtectedRoute requiredRole="Manager" layout="none">
              <AdminLayout><TenantBilling /></AdminLayout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/reports"
          element={
            <ProtectedRoute requiredRole="Manager" layout="none">
              <AdminLayout><TenantReports /></AdminLayout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/prospects"
          element={
            <ProtectedRoute requiredRole="Manager" layout="none">
              <AdminLayout><Prospects /></AdminLayout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/coverage-map"
          element={
            <ProtectedRoute requiredRole="Manager" layout="none">
              <AdminLayout><CoverageMap /></AdminLayout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/prospect-categories"
          element={
            <ProtectedRoute requiredRole="Manager" layout="none">
              <AdminLayout><ProspectCategories /></AdminLayout>
            </ProtectedRoute>
          }
        />

        {/* Catch-all */}
        <Route path="*" element={<Navigate to="/dashboard" replace />} />
      </Routes>
    </ErrorBoundary>
  );
}
