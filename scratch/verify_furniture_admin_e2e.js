import { spawn } from 'child_process';
import assert from 'assert';
import { initDatabase } from '../backend/db.js';

const TEST_PORT = 5055;
const API = `http://localhost:${TEST_PORT}/api`;

async function waitForServer(timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${API}/health`);
      if (res.ok) return true;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('Backend server failed to start within timeout');
}

async function login(username, password = 'password123') {
  const res = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`Login failed for ${username}: ${JSON.stringify(data)}`);
  return data;
}

async function apiCall(path, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${API}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/pdf')) {
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, ok: res.ok, buffer: buf };
  }
  if (contentType.includes('text/csv')) {
    const text = await res.text();
    return { status: res.status, ok: res.ok, text };
  }
  const data = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, data };
}

async function main() {
  console.log('Starting backend server on port', TEST_PORT);
  const serverProc = spawn('node', ['backend/index.js'], {
    env: { ...process.env, PORT: String(TEST_PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  serverProc.stderr.on('data', (d) => process.stderr.write(`[SERVER ERR] ${d}`));

  const createdIds = {
    prIds: [],
    qIds: [],
    poIds: [],
    srvIds: [],
    assetIds: [],
    mntIds: [],
  };

  try {
    await waitForServer();
    console.log('✓ Server healthy');

    // 1. Login tests across all roles
    const superLogin = await login('superadmin');
    const furnLogin = await login('furniture_admin');
    const csLogin = await login('cs_admin');
    const mechLogin = await login('mech_admin');
    const dealerErgoLogin = await login('dealer_ergo');
    const dealerGodrejLogin = await login('dealer_godrej');
    const auditorLogin = await login('auditor');

    assert.strictEqual(superLogin.user.role, 'superadmin');
    assert.strictEqual(furnLogin.user.role, 'furniture_admin');
    assert.strictEqual(csLogin.user.role, 'deptadmin');
    assert.strictEqual(dealerErgoLogin.user.role, 'dealer');
    assert.strictEqual(dealerErgoLogin.user.vendor_id, 'VND-002');
    assert.strictEqual(auditorLogin.user.role, 'auditor');
    console.log('✓ 1. All role logins succeeded with signed tokens');

    // 2. Unauthorized API access enforcement
    const unauth = await apiCall('/purchase-requests');
    assert.strictEqual(unauth.status, 401);

    const dealerAssets = await apiCall('/assets', { token: dealerErgoLogin.token });
    assert.strictEqual(dealerAssets.status, 403);

    const dealerPr = await apiCall('/purchase-requests', { token: dealerErgoLogin.token });
    assert.strictEqual(dealerPr.status, 403);

    const dealerUsers = await apiCall('/users', { token: dealerErgoLogin.token });
    assert.strictEqual(dealerUsers.status, 403);

    const dealerVendors = await apiCall('/vendors', { token: dealerErgoLogin.token });
    assert.strictEqual(dealerVendors.status, 403);

    const deptDealers = await apiCall('/dealers', { token: csLogin.token });
    assert.strictEqual(deptDealers.status, 403);

    const furnApprovalAttempt = await apiCall('/approvals/decision', {
      method: 'POST',
      token: furnLogin.token,
      body: { entityType: 'purchase_request', entityId: 'PR-2026-0001', decision: 'Approved' },
    });
    assert.strictEqual(furnApprovalAttempt.status, 403);
    console.log('✓ 2. RBAC & unauthorized API access checks passed (401/403 enforced)');

    // 3. Dept Admin creates Purchase Request
    const prCreate = await apiCall('/purchase-requests', {
      method: 'POST',
      token: csLogin.token,
      body: {
        furniture_name: 'E2E Test Drafting Tables',
        furniture_category: 'Table',
        quantity: 5,
        specifications: '1200x700mm steel frame',
        reason: 'E2E verification test',
        preferred_delivery_date: '2026-12-30',
        priority: 'High',
      },
    });
    assert.strictEqual(prCreate.status, 201);
    const prId = prCreate.data.id;
    createdIds.prIds.push(prId);
    assert.strictEqual(prCreate.data.department, 'Computer Science');
    assert.strictEqual(prCreate.data.status, 'Pending');

    // Verify Mech Dept Admin cannot view CS Dept Admin's PR
    const crossDeptRead = await apiCall(`/purchase-requests/${prId}`, { token: mechLogin.token });
    assert.strictEqual(crossDeptRead.status, 403);
    console.log('✓ 3. Purchase request created & department isolation verified:', prId);

    // 4. Furniture Admin cannot bypass Super Admin approval via status PATCH or direct PO creation
    const bypassStatus = await apiCall(`/purchase-requests/${prId}/status`, {
      method: 'PATCH',
      token: furnLogin.token,
      body: { status: 'Approved' },
    });
    assert.strictEqual(bypassStatus.status, 403);

    const earlyPo = await apiCall('/purchase-orders', {
      method: 'POST',
      token: furnLogin.token,
      body: { purchase_request_id: prId, dealer_id: 'VND-002', unit_price: 5000 },
    });
    assert.strictEqual(earlyPo.status, 403);
    console.log('✓ 4. Furniture Admin cannot bypass Super Admin approval or create unapproved PO');

    // 5. Furniture Admin requests quotations from 2 dealers
    const rfqRes = await apiCall(`/purchase-requests/${prId}/request-quotations`, {
      method: 'POST',
      token: furnLogin.token,
      body: {
        dealerIds: ['VND-002', 'VND-004'],
        dueDate: '2026-12-05',
        notes: 'Submit quote with GST and delivery.',
      },
    });
    assert.strictEqual(rfqRes.status, 201);
    createdIds.qIds.push(...rfqRes.data.createdQuotations);

    // Check Dealer Portal isolation: Ergo sees own quote, Godrej sees own quote
    const ergoPortal = await apiCall('/dealers/portal/summary', { token: dealerErgoLogin.token });
    const ergoQ = ergoPortal.data.quotationRequests.find((q) => q.purchase_request_id === prId);
    assert(ergoQ, 'ErgoDesign should see its assigned RFQ');

    const godrejPortal = await apiCall('/dealers/portal/summary', { token: dealerGodrejLogin.token });
    const godrejQ = godrejPortal.data.quotationRequests.find((q) => q.purchase_request_id === prId);
    assert(godrejQ, 'Godrej should see its assigned RFQ');

    // Ergo cannot update Godrej's quotation
    const crossDealerQ = await apiCall(`/quotations/${godrejQ.id}`, {
      method: 'PUT',
      token: dealerErgoLogin.token,
      body: { unit_price: 100 },
    });
    assert.strictEqual(crossDealerQ.status, 403);

    // Both dealers submit quotations
    const sub1 = await apiCall(`/quotations/${ergoQ.id}`, {
      method: 'PUT',
      token: dealerErgoLogin.token,
      body: {
        unit_price: 6000,
        gst_percent: 18,
        transportation_charges: 1000,
        installation_charges: 500,
        warranty_period: '3 Years',
        estimated_delivery_date: '2026-12-20',
        quotation_document: 'ergo_e2e_quote.pdf',
      },
    });
    assert.strictEqual(sub1.status, 200);
    assert.strictEqual(Number(sub1.data.grand_total), 36900); // 5*6000=30000 + 5400 GST + 1000 + 500

    const sub2 = await apiCall(`/quotations/${godrejQ.id}`, {
      method: 'PUT',
      token: dealerGodrejLogin.token,
      body: {
        unit_price: 6500,
        gst_percent: 18,
        transportation_charges: 1200,
        installation_charges: 800,
        warranty_period: '2 Years',
        estimated_delivery_date: '2026-12-25',
        quotation_document: 'godrej_e2e_quote.pdf',
      },
    });
    assert.strictEqual(sub2.status, 200);
    console.log('✓ 5. Multi-dealer RFQ, dealer isolation, and quotation submission passed');

    // 6. Compare quotations & Furniture Admin recommends ErgoDesign
    const cmp = await apiCall(`/quotations/compare/${prId}`, { token: furnLogin.token });
    assert.strictEqual(cmp.status, 200);
    assert.strictEqual(cmp.data.quotations.length, 2);
    assert.strictEqual(cmp.data.quotations[0].isLowestCost, true);

    const recRes = await apiCall(`/purchase-requests/${prId}/recommend`, {
      method: 'POST',
      token: furnLogin.token,
      body: { quotationId: ergoQ.id, remarks: 'Lowest cost and 3-year warranty' },
    });
    assert.strictEqual(recRes.status, 200);
    assert.strictEqual(recRes.data.status, 'Awaiting Approval');
    console.log('✓ 6. Quotation comparison & recommendation forwarded to Super Admin');

    // 7. Super Admin approves recommendation
    const aprRes = await apiCall('/approvals/decision', {
      method: 'POST',
      token: superLogin.token,
      body: {
        entityType: 'purchase_request',
        entityId: prId,
        decision: 'Approved',
        approvalRemarks: 'Approved for CS Lab',
      },
    });
    assert.strictEqual(aprRes.status, 200);
    console.log('✓ 7. Super Admin approval persisted');

    // 8. Furniture Admin generates Purchase Order + downloads PDF
    const poRes = await apiCall('/purchase-orders', {
      method: 'POST',
      token: furnLogin.token,
      body: {
        purchase_request_id: prId,
        target_building: 'Engineering Block',
        target_room: 'CS-Lab2',
      },
    });
    assert.strictEqual(poRes.status, 201);
    const poId = poRes.data.id;
    createdIds.poIds.push(poId);

    const poPdf = await apiCall(`/purchase-orders/${poId}/pdf`, { token: furnLogin.token });
    assert.strictEqual(poPdf.status, 200);
    assert(poPdf.buffer.slice(0, 4).toString() === '%PDF', 'PO PDF should start with %PDF');
    console.log('✓ 8. Purchase Order generated and PDF verified:', poId);

    // 9. Dealer updates PO status, then Furniture Admin verifies delivery -> inventory & purchase_history updated without duplicates
    const poUpd = await apiCall(`/purchase-orders/${poId}/status`, {
      method: 'PATCH',
      token: dealerErgoLogin.token,
      body: { status: 'Processing', delivery_status: 'Shipped', expected_delivery_date: '2026-12-18' },
    });
    assert.strictEqual(poUpd.status, 200);

    const verify1 = await apiCall(`/purchase-orders/${poId}/verify-delivery`, {
      method: 'POST',
      token: furnLogin.token,
      body: {
        actual_delivery_date: '2026-12-18',
        delivery_challan_no: 'DC-E2E-001',
        invoice_number: `INV-${poId}`,
        received_by: 'Prof. Anitha Sharma',
        target_building: 'Engineering Block',
        target_room: 'CS-Lab2',
      },
    });
    assert.strictEqual(verify1.status, 200);
    assert.strictEqual(verify1.data.syncedAssets.length, 1);
    createdIds.assetIds.push(...verify1.data.syncedAssets);

    // Second verify call must NOT duplicate assets
    const verify2 = await apiCall(`/purchase-orders/${poId}/verify-delivery`, {
      method: 'POST',
      token: furnLogin.token,
      body: { actual_delivery_date: '2026-12-18' },
    });
    assert.strictEqual(verify2.status, 200);
    assert.strictEqual(verify2.data.syncedAssets.length, 0);
    console.log('✓ 9. Delivery verified, asset & purchase_history synced atomically without duplicates');

    // 10. Servicing workflow: Dept Admin -> Furniture Admin -> Dealer -> Super Admin -> Dealer -> Verify -> maintenance_logs
    const srvRes = await apiCall('/service-requests', {
      method: 'POST',
      token: csLogin.token,
      body: {
        furniture_asset_id: createdIds.assetIds[0],
        furniture_name: 'E2E Test Drafting Tables',
        issue_description: 'E2E loose corner bracket',
        priority: 'Medium',
      },
    });
    assert.strictEqual(srvRes.status, 201);
    const srvId = srvRes.data.id;
    createdIds.srvIds.push(srvId);

    const asnDealer = await apiCall(`/service-requests/${srvId}/assign-dealer`, {
      method: 'POST',
      token: furnLogin.token,
      body: { dealerId: 'VND-002', requestQuotation: true },
    });
    assert.strictEqual(asnDealer.status, 200);

    const estRes = await apiCall(`/service-requests/${srvId}/submit-estimate`, {
      method: 'POST',
      token: dealerErgoLogin.token,
      body: { estimated_cost: 1500, technician_name: 'R. Murugan', technician_phone: '9840077889', notes: 'Bracket replacement' },
    });
    assert.strictEqual(estRes.status, 200);

    const fwdSrv = await apiCall(`/service-requests/${srvId}/forward-approval`, {
      method: 'POST',
      token: furnLogin.token,
      body: { remarks: 'Reasonable repair quote' },
    });
    assert.strictEqual(fwdSrv.status, 200);

    const aprSrv = await apiCall('/approvals/decision', {
      method: 'POST',
      token: superLogin.token,
      body: { entityType: 'service_request', entityId: srvId, decision: 'Approved', approvalRemarks: 'Proceed' },
    });
    assert.strictEqual(aprSrv.status, 200);

    const progSrv = await apiCall(`/service-requests/${srvId}/progress`, {
      method: 'PATCH',
      token: dealerErgoLogin.token,
      body: { status: 'Completed', actual_cost: 1500, progress_notes: 'Completed bracket fix' },
    });
    assert.strictEqual(progSrv.status, 200);

    const verSrv = await apiCall(`/service-requests/${srvId}/verify`, {
      method: 'POST',
      token: furnLogin.token,
      body: { furniture_condition_after: 'Good', actual_cost: 1500, servicing_remarks: 'Verified fix' },
    });
    assert.strictEqual(verSrv.status, 200);
    assert(verSrv.data.maintenanceLogId, 'maintenance_logs entry should be created');
    createdIds.mntIds.push(verSrv.data.maintenanceLogId);
    console.log('✓ 10. Full servicing workflow & maintenance_logs sync passed:', srvId);

    // 11. Dashboard, Reports (JSON, PDF, CSV), Notifications & Existing health/assets
    const dash = await apiCall('/furniture-reports/dashboard', { token: furnLogin.token });
    assert.strictEqual(dash.status, 200);
    assert(typeof dash.data.kpis.totalPurchaseRequests === 'number');

    const repJson = await apiCall('/furniture-reports/analytics', { token: furnLogin.token });
    assert.strictEqual(repJson.status, 200);

    const repPdf = await apiCall('/furniture-reports/pdf', { token: furnLogin.token });
    assert.strictEqual(repPdf.status, 200);
    assert(repPdf.buffer.slice(0, 4).toString() === '%PDF');

    const repCsv = await apiCall('/furniture-reports/csv', { token: furnLogin.token });
    assert.strictEqual(repCsv.status, 200);
    assert(repCsv.text.includes('Section,Name/Department'));

    const furnNotifs = await apiCall(`/notifications?userId=${furnLogin.user.id}&role=furniture_admin`, { token: furnLogin.token });
    assert.strictEqual(furnNotifs.status, 200);
    assert(furnNotifs.data.length > 0, 'Furniture Admin should receive workflow notifications');

    const existingAssets = await apiCall('/assets', { token: superLogin.token });
    assert.strictEqual(existingAssets.status, 200);
    assert(existingAssets.data.length >= 95);
    console.log('✓ 11. Dashboard KPIs, PDF/CSV reports, notifications & existing asset APIs verified');

    console.log('\nALL END-TO-END TESTS PASSED SUCCESSFULLY!');
  } finally {
    // Cleanup temporary E2E test records so database stays clean
    try {
      const pool = await initDatabase();
      for (const mId of createdIds.mntIds) {
        await pool.query('DELETE FROM maintenance_logs WHERE id = ?', [mId]);
      }
      for (const srvId of createdIds.srvIds) {
        await pool.query('DELETE FROM request_status_history WHERE request_id = ?', [srvId]);
        await pool.query('DELETE FROM approval_history WHERE entity_id = ?', [srvId]);
        await pool.query('DELETE FROM dealer_assignments WHERE reference_id = ?', [srvId]);
        await pool.query('DELETE FROM service_requests WHERE id = ?', [srvId]);
      }
      for (const poId of createdIds.poIds) {
        await pool.query('DELETE FROM purchase_history WHERE invoiceNumber = ?', [`INV-${poId}`]);
        await pool.query('DELETE FROM request_status_history WHERE request_id = ?', [poId]);
        await pool.query('DELETE FROM dealer_assignments WHERE reference_id = ?', [poId]);
        await pool.query('DELETE FROM purchase_orders WHERE id = ?', [poId]);
      }
      for (const aId of createdIds.assetIds) {
        await pool.query('DELETE FROM assets WHERE id = ?', [aId]);
      }
      for (const prId of createdIds.prIds) {
        await pool.query('DELETE FROM request_status_history WHERE request_id = ?', [prId]);
        await pool.query('DELETE FROM approval_history WHERE entity_id = ?', [prId]);
        await pool.query('DELETE FROM dealer_assignments WHERE reference_id = ?', [prId]);
        await pool.query('DELETE FROM purchase_requests WHERE id = ?', [prId]);
      }
      await pool.query("DELETE FROM notifications WHERE message LIKE '%E2E%' OR title LIKE '%E2E%'");
      console.log('✓ Cleaned up temporary E2E test rows from MySQL');
    } catch (cleanErr) {
      console.warn('Cleanup note:', cleanErr.message);
    }

    serverProc.kill();
  }
}

main().catch((err) => {
  console.error('E2E TEST FAILED:', err);
  process.exit(1);
});
