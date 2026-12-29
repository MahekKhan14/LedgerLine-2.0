/**
 * The declarative definition of every record type Ledgerline synchronises from the systems of record.
 * One definition drives: the mirror table (src_*), the mapper and validator, duplicate detection,
 * the sync console and the reconciliation checks. Nothing here is specific to a vendor product.
 */
export const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

const text = (max = 200, extra = {}) => ({ type: 'text', max, ...extra });
const date = (extra = {}) => ({ type: 'date', ...extra });
const num = (min, max, extra = {}) => ({ type: 'num', min, max, ...extra });
const email = (extra = {}) => ({ type: 'email', max: 120, ...extra });
const oneOf = (list, def, alias = {}) => ({ type: 'enum', values: list, default: def, alias });

export const LEAVE_ALIASES = {
  sick: 'leave', casual: 'leave', earned: 'leave', privilege: 'leave', medical: 'leave', maternity: 'leave', paternity: 'leave', 'comp off': 'leave', compoff: 'leave', absent: 'leave', pto: 'leave',
  public_holiday: 'holiday', 'public holiday': 'holiday', 'weekly off': 'holiday', 'half day': 'half_day', halfday: 'half_day', wfh: 'wfh', remote: 'wfh', office: 'present', working: 'present',
};

/** Order matters: parents are loaded before the records that point at them. */
export const ORDER = ['customer', 'employee', 'project', 'assignment', 'attendance', 'task', 'timesheet'];

export const ENTITIES = {
  customer: {
    table: 'src_customer', label: 'Customers', group: 'Project and customer details', natural: ['name'],
    fields: {
      name: text(150, { required: true }), gstin: text(15, { upper: true, pattern: GSTIN_RE, patternMsg: 'is not a valid GSTIN' }), state_code: text(2, { pattern: /^\d{2}$/, patternMsg: 'must be a two digit GST state code' }),
      address: text(300), contact_email: email(), payment_terms_days: num(0, 180, { integer: true, default: 30 }), status: oneOf(['active', 'inactive'], 'active'),
    },
    refs: {}, projects_to: 'clients', owned: ['name', 'gstin', 'state_code', 'address', 'contact_email', 'payment_terms_days'],
  },
  employee: {
    table: 'src_employee', label: 'Employees and resources', group: 'Employee and resource information', natural: ['email'],
    fields: { name: text(80, { required: true }), email: email(), title: text(80, { default: 'Not set' }), department: text(80), status: oneOf(['active', 'inactive'], 'active') },
    refs: {}, projects_to: 'resources', owned: ['name', 'title'],
  },
  project: {
    table: 'src_project', label: 'Projects', group: 'Project and customer details', natural: ['customer_id', 'name'],
    fields: {
      customer_id: text(100, { required: true }), name: text(150, { required: true }), billing_type: oneOf(['TM', 'FIXED'], 'TM', { 't&m': 'TM', time_and_material: 'TM', fixed_price: 'FIXED' }),
      rate_per_day: num(0, 1000000), owner_email: email(), status: oneOf(['active', 'on_hold', 'closed'], 'active', { open: 'active', completed: 'closed', hold: 'on_hold', 'on hold': 'on_hold', paused: 'on_hold', 'in progress': 'active', cancelled: 'closed' }), start_date: date(), end_date: date(),
    },
    refs: { customer_id: 'customer' }, projects_to: 'projects', owned: ['name', 'billing_type', 'rate_per_day', 'status', 'start_date', 'end_date'],
    check: (v) => (v.start_date && v.end_date && v.end_date < v.start_date ? ['end_date is before start_date.'] : []),
  },
  assignment: {
    table: 'src_assignment', label: 'Resource assignments', group: 'Resource assignments', natural: ['employee_id', 'project_id', 'start_date'],
    fields: {
      employee_id: text(100, { required: true }), project_id: text(100, { required: true }), start_date: date({ required: true }), end_date: date({ required: true }),
      allocation_pct: num(0, 100, { default: 100 }), billable_pct: num(0, 100, { default: 100 }), rate_per_day: num(0, 1000000),
    },
    refs: { employee_id: 'employee', project_id: 'project' }, projects_to: 'allocations', owned: ['start_date', 'end_date', 'billable_pct'],
    check: (v) => (v.end_date < v.start_date ? ['end_date is before start_date.'] : []),
  },
  attendance: {
    table: 'src_attendance', label: 'Attendance and leave', group: 'Attendance and leave', natural: ['employee_id', 'work_date'],
    // Only the coarse kind of day is kept. Reasons for leave, including medical reasons, are never stored.
    fields: { employee_id: text(100, { required: true }), work_date: date({ required: true }), kind: oneOf(['present', 'leave', 'half_day', 'holiday', 'wfh'], 'present', LEAVE_ALIASES) },
    refs: { employee_id: 'employee' }, projects_to: null, owned: [],
  },
  task: {
    table: 'src_task', label: 'Tasks and milestones', group: 'Tasks and milestones', natural: ['project_id', 'title'],
    fields: {
      project_id: text(100, { required: true }), title: text(200, { required: true }), assignee_id: text(100),
      status: oneOf(['todo', 'in_progress', 'blocked', 'done'], 'todo', { open: 'todo', new: 'todo', 'in progress': 'in_progress', doing: 'in_progress', closed: 'done', complete: 'done', completed: 'done' }),
      due_date: date(), is_milestone: { type: 'bool', default: 0 },
    },
    refs: { project_id: 'project', assignee_id: 'employee' }, projects_to: null, owned: [],
  },
  timesheet: {
    table: 'src_timesheet', label: 'Timesheets and logged hours', group: 'Timesheets and logged hours', natural: ['employee_id', 'project_id', 'task_id', 'work_date'],
    fields: {
      employee_id: text(100, { required: true }), project_id: text(100, { required: true }), task_id: text(100), work_date: date({ required: true }),
      hours: num(0.25, 24, { required: true }), billable: { type: 'bool', default: 1 },
      approval: oneOf(['draft', 'submitted', 'approved', 'rejected'], 'submitted', { pending: 'submitted', open: 'draft', saved: 'draft', accepted: 'approved' }),
    },
    refs: { employee_id: 'employee', project_id: 'project', task_id: 'task' }, projects_to: 'billing_records', owned: [],
  },
};

export const FEED_FIELDS = (key) => Object.keys(ENTITIES[key].fields);
// MySQL column types for the mirror tables. Dates stay real DATE columns; numbers keep four decimals (the mapper rounds to four).
export const sqlType = (def) => {
  if (def.type === 'num') return 'DECIMAL(16,4)';
  if (def.type === 'bool') return 'TINYINT(1)';
  if (def.type === 'date') return 'DATE';
  if (def.type === 'enum') return 'VARCHAR(20)';
  return `VARCHAR(${def.max || 200})`;
};
