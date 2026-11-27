-- ============================================================================
-- Migration: Furniture Admin Procurement & Servicing Module
-- Database: asset_management_db (MySQL 8+)
-- Description: Extends users/vendors tables and adds purchase requests,
--              dealer quotations, purchase orders, purchase order items,
--              service requests, dealer assignments, approval history,
--              request status history, and dealer communications tables.
-- ============================================================================

-- 1. Expand users.role ENUM to include furniture_admin and dealer, and add vendor_id
ALTER TABLE users
  MODIFY COLUMN role ENUM('superadmin', 'deptadmin', 'auditor', 'faculty', 'furniture_admin', 'dealer') NOT NULL;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS vendor_id VARCHAR(50) NULL AFTER phone;

-- 2. Extend vendors table with status and dealer_type metadata
ALTER TABLE vendors
  ADD COLUMN IF NOT EXISTS vendor_type VARCHAR(100) DEFAULT 'Furniture & Equipment' AFTER services;

ALTER TABLE vendors
  ADD COLUMN IF NOT EXISTS status ENUM('Active', 'Inactive') DEFAULT 'Active' AFTER vendor_type;

-- 3. Purchase Requests
CREATE TABLE IF NOT EXISTS purchase_requests (
  id VARCHAR(50) PRIMARY KEY,
  department VARCHAR(100) NOT NULL,
  requested_by_id VARCHAR(50) NULL,
  requested_by_name VARCHAR(150) NOT NULL,
  furniture_name VARCHAR(255) NOT NULL,
  furniture_category VARCHAR(100) NOT NULL,
  sub_category VARCHAR(100) NULL,
  quantity INT NOT NULL DEFAULT 1,
  specifications TEXT,
  reason TEXT NOT NULL,
  preferred_delivery_date DATE NULL,
  priority ENUM('Low', 'Medium', 'High', 'Urgent') NOT NULL DEFAULT 'Medium',
  supporting_documents LONGTEXT NULL,
  status ENUM(
    'Pending',
    'Under Review',
    'Quotation Requested',
    'Quotation Received',
    'Awaiting Approval',
    'Approved',
    'Rejected',
    'Order Placed',
    'Partially Delivered',
    'Delivered',
    'Completed'
  ) NOT NULL DEFAULT 'Pending',
  internal_remarks TEXT NULL,
  info_request_note TEXT NULL,
  department_response TEXT NULL,
  recommended_quotation_id VARCHAR(50) NULL,
  assigned_furniture_admin_id VARCHAR(50) NULL,
  approved_by_id VARCHAR(50) NULL,
  approved_by_name VARCHAR(150) NULL,
  approval_date DATETIME NULL,
  rejection_reason TEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_pr_department (department),
  INDEX idx_pr_status (status),
  INDEX idx_pr_priority (priority),
  INDEX idx_pr_created (created_at),
  CONSTRAINT fk_pr_requested_by FOREIGN KEY (requested_by_id) REFERENCES users(id) ON DELETE SET NULL
);

-- 4. Dealer Quotations (supports both purchase and servicing quotations)
CREATE TABLE IF NOT EXISTS dealer_quotations (
  id VARCHAR(50) PRIMARY KEY,
  purchase_request_id VARCHAR(50) NULL,
  service_request_id VARCHAR(50) NULL,
  quotation_type ENUM('purchase', 'servicing') NOT NULL DEFAULT 'purchase',
  dealer_id VARCHAR(50) NOT NULL,
  furniture_name VARCHAR(255) NOT NULL,
  quantity INT NOT NULL DEFAULT 1,
  unit_price DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  total_price DECIMAL(14, 2) NOT NULL DEFAULT 0.00,
  gst_percent DECIMAL(5, 2) NOT NULL DEFAULT 18.00,
  gst_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  transportation_charges DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  installation_charges DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  grand_total DECIMAL(14, 2) NOT NULL DEFAULT 0.00,
  warranty_period VARCHAR(100) NULL,
  estimated_delivery_date DATE NULL,
  delivery_duration_days INT NULL,
  quotation_document VARCHAR(500) NULL,
  quotation_document_data LONGTEXT NULL,
  additional_remarks TEXT NULL,
  status ENUM('Requested', 'Submitted', 'Under Review', 'Recommended', 'Approved', 'Rejected') NOT NULL DEFAULT 'Requested',
  recommended_by VARCHAR(150) NULL,
  recommended_at DATETIME NULL,
  submitted_at DATETIME NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_dq_pr (purchase_request_id),
  INDEX idx_dq_sr (service_request_id),
  INDEX idx_dq_dealer (dealer_id),
  INDEX idx_dq_status (status),
  CONSTRAINT fk_dq_pr FOREIGN KEY (purchase_request_id) REFERENCES purchase_requests(id) ON DELETE CASCADE,
  CONSTRAINT fk_dq_dealer FOREIGN KEY (dealer_id) REFERENCES vendors(id) ON DELETE RESTRICT
);

-- 5. Purchase Orders
CREATE TABLE IF NOT EXISTS purchase_orders (
  id VARCHAR(50) PRIMARY KEY,
  po_number VARCHAR(50) UNIQUE NOT NULL,
  purchase_request_id VARCHAR(50) NOT NULL,
  quotation_id VARCHAR(50) NULL,
  dealer_id VARCHAR(50) NOT NULL,
  dealer_name VARCHAR(200) NOT NULL,
  department VARCHAR(100) NOT NULL,
  subtotal DECIMAL(14, 2) NOT NULL DEFAULT 0.00,
  gst_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  transportation_charges DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  installation_charges DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  total_amount DECIMAL(14, 2) NOT NULL DEFAULT 0.00,
  order_date DATE NOT NULL,
  expected_delivery_date DATE NULL,
  actual_delivery_date DATE NULL,
  payment_status ENUM('Pending', 'Partial', 'Paid') NOT NULL DEFAULT 'Pending',
  delivery_status ENUM('Pending', 'Processing', 'Shipped', 'Partially Delivered', 'Delivered', 'Verified') NOT NULL DEFAULT 'Pending',
  status ENUM('Draft', 'Awaiting Approval', 'Approved', 'Sent to Dealer', 'Processing', 'Partially Delivered', 'Delivered', 'Cancelled') NOT NULL DEFAULT 'Draft',
  delivery_notes TEXT NULL,
  delivery_challan_no VARCHAR(100) NULL,
  invoice_number VARCHAR(100) NULL,
  received_by VARCHAR(150) NULL,
  verified_by VARCHAR(150) NULL,
  verified_at DATETIME NULL,
  inventory_synced BOOLEAN NOT NULL DEFAULT FALSE,
  created_by_id VARCHAR(50) NULL,
  created_by_name VARCHAR(150) NULL,
  approved_by_id VARCHAR(50) NULL,
  approved_by_name VARCHAR(150) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_po_pr (purchase_request_id),
  INDEX idx_po_dealer (dealer_id),
  INDEX idx_po_department (department),
  INDEX idx_po_status (status),
  INDEX idx_po_order_date (order_date),
  CONSTRAINT fk_po_pr FOREIGN KEY (purchase_request_id) REFERENCES purchase_requests(id) ON DELETE RESTRICT,
  CONSTRAINT fk_po_dealer FOREIGN KEY (dealer_id) REFERENCES vendors(id) ON DELETE RESTRICT
);

-- 6. Purchase Order Items
CREATE TABLE IF NOT EXISTS purchase_order_items (
  id VARCHAR(50) PRIMARY KEY,
  purchase_order_id VARCHAR(50) NOT NULL,
  furniture_name VARCHAR(255) NOT NULL,
  category VARCHAR(100) NULL,
  sub_category VARCHAR(100) NULL,
  specifications TEXT NULL,
  quantity INT NOT NULL DEFAULT 1,
  delivered_quantity INT NOT NULL DEFAULT 0,
  unit_price DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  gst_percent DECIMAL(5, 2) NOT NULL DEFAULT 18.00,
  gst_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  total_price DECIMAL(14, 2) NOT NULL DEFAULT 0.00,
  warranty_period VARCHAR(100) NULL,
  target_building VARCHAR(100) NULL,
  target_room VARCHAR(100) NULL,
  created_asset_id VARCHAR(50) NULL,
  INDEX idx_poi_po (purchase_order_id),
  CONSTRAINT fk_poi_po FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders(id) ON DELETE CASCADE
);

-- 7. Service Requests
CREATE TABLE IF NOT EXISTS service_requests (
  id VARCHAR(50) PRIMARY KEY,
  department VARCHAR(100) NOT NULL,
  requested_by_id VARCHAR(50) NULL,
  requested_by_name VARCHAR(150) NOT NULL,
  furniture_asset_id VARCHAR(50) NOT NULL,
  furniture_name VARCHAR(255) NOT NULL,
  furniture_location VARCHAR(255) NULL,
  issue_description TEXT NOT NULL,
  issue_images LONGTEXT NULL,
  priority ENUM('Low', 'Medium', 'High', 'Urgent') NOT NULL DEFAULT 'Medium',
  request_date DATE NOT NULL,
  status ENUM(
    'Pending',
    'Under Review',
    'Dealer Assigned',
    'Quotation Awaited',
    'Awaiting Approval',
    'Approved',
    'In Progress',
    'Completed',
    'Verified',
    'Rejected',
    'Cancelled'
  ) NOT NULL DEFAULT 'Pending',
  assigned_dealer_id VARCHAR(50) NULL,
  assigned_dealer_name VARCHAR(200) NULL,
  estimated_cost DECIMAL(12, 2) DEFAULT 0.00,
  actual_cost DECIMAL(12, 2) DEFAULT 0.00,
  technician_name VARCHAR(150) NULL,
  technician_phone VARCHAR(50) NULL,
  progress_notes TEXT NULL,
  completion_evidence LONGTEXT NULL,
  servicing_remarks TEXT NULL,
  furniture_condition_after ENUM('Good', 'Fair', 'Poor', 'Damaged') NULL,
  maintenance_log_id VARCHAR(50) NULL,
  approved_by_id VARCHAR(50) NULL,
  approved_by_name VARCHAR(150) NULL,
  approval_date DATETIME NULL,
  rejection_reason TEXT NULL,
  verified_by VARCHAR(150) NULL,
  verified_at DATETIME NULL,
  completed_at DATETIME NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_sr_department (department),
  INDEX idx_sr_asset (furniture_asset_id),
  INDEX idx_sr_dealer (assigned_dealer_id),
  INDEX idx_sr_status (status),
  INDEX idx_sr_request_date (request_date),
  CONSTRAINT fk_sr_dealer FOREIGN KEY (assigned_dealer_id) REFERENCES vendors(id) ON DELETE SET NULL
);

-- 8. Dealer Assignments
CREATE TABLE IF NOT EXISTS dealer_assignments (
  id VARCHAR(50) PRIMARY KEY,
  assignment_type ENUM('quotation_request', 'purchase_order', 'servicing') NOT NULL,
  reference_id VARCHAR(50) NOT NULL,
  dealer_id VARCHAR(50) NOT NULL,
  dealer_name VARCHAR(200) NOT NULL,
  assigned_by_id VARCHAR(50) NULL,
  assigned_by_name VARCHAR(150) NULL,
  status ENUM('Pending', 'Accepted', 'In Progress', 'Submitted', 'Completed', 'Declined') NOT NULL DEFAULT 'Pending',
  due_date DATE NULL,
  communication_notes TEXT NULL,
  dealer_response TEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_da_dealer (dealer_id),
  INDEX idx_da_ref (assignment_type, reference_id),
  CONSTRAINT fk_da_dealer FOREIGN KEY (dealer_id) REFERENCES vendors(id) ON DELETE CASCADE
);

-- 9. Approval History
CREATE TABLE IF NOT EXISTS approval_history (
  id VARCHAR(50) PRIMARY KEY,
  entity_type ENUM('purchase_request', 'quotation', 'purchase_order', 'service_request') NOT NULL,
  entity_id VARCHAR(50) NOT NULL,
  related_request_id VARCHAR(50) NULL,
  submitted_by_id VARCHAR(50) NULL,
  submitted_by_name VARCHAR(150) NULL,
  estimated_amount DECIMAL(14, 2) DEFAULT 0.00,
  recommended_dealer_id VARCHAR(50) NULL,
  recommended_dealer_name VARCHAR(200) NULL,
  action ENUM('Submitted', 'Approved', 'Rejected') NOT NULL DEFAULT 'Submitted',
  approved_by_id VARCHAR(50) NULL,
  approved_by_name VARCHAR(150) NULL,
  approval_date DATETIME NULL,
  rejection_reason TEXT NULL,
  approval_remarks TEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_ah_entity (entity_type, entity_id),
  INDEX idx_ah_action (action)
);

-- 10. Request Status History
CREATE TABLE IF NOT EXISTS request_status_history (
  id VARCHAR(50) PRIMARY KEY,
  request_type ENUM('purchase', 'servicing', 'purchase_order', 'quotation') NOT NULL,
  request_id VARCHAR(50) NOT NULL,
  previous_status VARCHAR(50) NULL,
  new_status VARCHAR(50) NOT NULL,
  changed_by_id VARCHAR(50) NULL,
  changed_by_name VARCHAR(150) NULL,
  changed_by_role VARCHAR(50) NULL,
  remarks TEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_rsh_req (request_type, request_id)
);

-- 11. Dealer Communications
CREATE TABLE IF NOT EXISTS dealer_communications (
  id VARCHAR(50) PRIMARY KEY,
  dealer_id VARCHAR(50) NOT NULL,
  reference_type ENUM('general', 'purchase_request', 'quotation', 'purchase_order', 'service_request') DEFAULT 'general',
  reference_id VARCHAR(50) NULL,
  channel ENUM('Email', 'Phone', 'WhatsApp', 'Portal', 'In-Person') DEFAULT 'Portal',
  subject VARCHAR(255) NOT NULL,
  message TEXT NOT NULL,
  logged_by_id VARCHAR(50) NULL,
  logged_by_name VARCHAR(150) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_dc_dealer (dealer_id),
  CONSTRAINT fk_dc_dealer FOREIGN KEY (dealer_id) REFERENCES vendors(id) ON DELETE CASCADE
);
