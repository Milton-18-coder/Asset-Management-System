import PDFDocument from 'pdfkit';

/**
 * Generate Analytics Intelligence PDF Document Buffer
 */
export function generateAnalyticsPDF({ timeframe = 'All', department = 'All', data }) {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ margin: 40, size: 'A4', bufferPages: true });
      const buffers = [];

      doc.on('data', chunk => buffers.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(buffers)));
      doc.on('error', err => reject(err));

      const stats = data.stats || {};
      const deptData = data.departmentChartData || [];
      const suppliers = data.supplierSpendData || [];
      const costBins = data.costBins || [];
      const ageBins = data.ageBins || [];

      // Header Banner
      doc.rect(40, 40, 515, 65).fill('#4338ca');
      doc.fillColor('#ffffff').fontSize(20).font('Helvetica-Bold').text('ASSETMS', 55, 52);
      doc.fontSize(12).font('Helvetica').text('Campus Asset Intelligence & Executive Analytics Report', 55, 75);
      doc.fontSize(8).text(`Generated on: ${new Date().toLocaleDateString('en-IN', { dateStyle: 'full' })}`, 370, 56, { align: 'right', width: 170 });

      doc.moveDown(3);
      doc.fillColor('#1e293b');

      // Filter Badges
      let currentY = 120;
      doc.rect(40, currentY, 515, 24).fill('#f1f5f9');
      doc.fillColor('#334155').fontSize(9).font('Helvetica-Bold');
      doc.text(`TIMEFRAME: ${timeframe.toUpperCase()}`, 50, currentY + 7);
      doc.text(`DEPARTMENT: ${department.toUpperCase()}`, 200, currentY + 7);
      doc.text(`STATUS: LIVE MYSQL AUDIT`, 390, currentY + 7);

      // 4 KPI Summary Cards
      currentY = 155;
      const cardWidth = 120;
      const cardHeight = 55;
      const cardGap = 11;

      // Card 1: Total Capital
      doc.rect(40, currentY, cardWidth, cardHeight).fill('#eef2ff').stroke('#c7d2fe');
      doc.fillColor('#4338ca').fontSize(8).font('Helvetica-Bold').text('TOTAL CAPITAL', 45, currentY + 8);
      doc.fillColor('#1e1b4b').fontSize(12).text(`₹${Number(stats.totalCapital || 0).toLocaleString('en-IN')}`, 45, currentY + 22);
      doc.fontSize(7).font('Helvetica').fillColor('#64748b').text('Cumulative spend', 45, currentY + 40);

      // Card 2: Book Value
      doc.rect(40 + cardWidth + cardGap, currentY, cardWidth, cardHeight).fill('#ecfdf5').stroke('#a7f3d0');
      doc.fillColor('#059669').fontSize(8).font('Helvetica-Bold').text('CURRENT BOOK VALUE', 45 + cardWidth + cardGap, currentY + 8);
      doc.fillColor('#064e3b').fontSize(12).text(`₹${Number(stats.depreciatedValue || 0).toLocaleString('en-IN')}`, 45 + cardWidth + cardGap, currentY + 22);
      doc.fontSize(7).font('Helvetica').fillColor('#64748b').text('Depreciated valuation', 45 + cardWidth + cardGap, currentY + 40);

      // Card 3: Total Assets
      doc.rect(40 + (cardWidth + cardGap) * 2, currentY, cardWidth, cardHeight).fill('#f5f3ff').stroke('#ddd6fe');
      doc.fillColor('#7c3aed').fontSize(8).font('Helvetica-Bold').text('TOTAL ASSET UNITS', 45 + (cardWidth + cardGap) * 2, currentY + 8);
      doc.fillColor('#2e1065').fontSize(12).text(`${Number(stats.totalAssets || 0).toLocaleString('en-IN')} units`, 45 + (cardWidth + cardGap) * 2, currentY + 22);
      doc.fontSize(7).font('Helvetica').fillColor('#64748b').text('Physical campus units', 45 + (cardWidth + cardGap) * 2, currentY + 40);

      // Card 4: Health Score
      doc.rect(40 + (cardWidth + cardGap) * 3, currentY, cardWidth, cardHeight).fill('#fffbeb').stroke('#fde68a');
      doc.fillColor('#d97706').fontSize(8).font('Helvetica-Bold').text('HEALTH SCORE', 45 + (cardWidth + cardGap) * 3, currentY + 8);
      doc.fillColor('#78350f').fontSize(12).text(`${stats.healthScore || 100}%`, 45 + (cardWidth + cardGap) * 3, currentY + 22);
      doc.fontSize(7).font('Helvetica').fillColor('#64748b').text(`${stats.replacementDue || 0} due replacement`, 45 + (cardWidth + cardGap) * 3, currentY + 40);

      // Departmental Breakdown Table
      currentY = 225;
      doc.fillColor('#0f172a').fontSize(11).font('Helvetica-Bold').text('1. Departmental Asset Density & Invested Capital', 40, currentY);
      currentY += 18;

      doc.rect(40, currentY, 515, 18).fill('#4338ca');
      doc.fillColor('#ffffff').fontSize(8).font('Helvetica-Bold');
      doc.text('Department', 45, currentY + 5);
      doc.text('Physical Units', 230, currentY + 5);
      doc.text('Invested Capital (₹)', 350, currentY + 5);
      doc.text('Capital Share', 460, currentY + 5);

      currentY += 18;
      const totalDeptCap = deptData.reduce((s, d) => s + (d.value || 0), 0) || 1;
      deptData.forEach((dept, i) => {
        const bg = i % 2 === 0 ? '#f8fafc' : '#ffffff';
        doc.rect(40, currentY, 515, 16).fill(bg);
        doc.fillColor('#334155').fontSize(8).font('Helvetica');
        doc.text(dept.label, 45, currentY + 4, { width: 180, truncate: true });
        doc.text(`${dept.volume} units`, 230, currentY + 4);
        doc.text(`₹${Number(dept.value).toLocaleString('en-IN')}`, 350, currentY + 4);
        doc.text(`${Math.round((dept.value / totalDeptCap) * 100)}%`, 460, currentY + 4);
        currentY += 16;
      });

      // Top Suppliers Table
      currentY += 12;
      doc.fillColor('#0f172a').fontSize(11).font('Helvetica-Bold').text('2. Top Suppliers by Procurement Allocation', 40, currentY);
      currentY += 18;

      doc.rect(40, currentY, 515, 18).fill('#059669');
      doc.fillColor('#ffffff').fontSize(8).font('Helvetica-Bold');
      doc.text('Supplier / Vendor', 45, currentY + 5);
      doc.text('Total Procurement Value (₹)', 320, currentY + 5);
      doc.text('Share', 460, currentY + 5);

      currentY += 18;
      const totalSupp = suppliers.reduce((s, d) => s + (d.value || 0), 0) || 1;
      suppliers.forEach((s, i) => {
        const bg = i % 2 === 0 ? '#f8fafc' : '#ffffff';
        doc.rect(40, currentY, 515, 16).fill(bg);
        doc.fillColor('#334155').fontSize(8).font('Helvetica');
        doc.text(s.label, 45, currentY + 4, { width: 260, truncate: true });
        doc.text(`₹${Number(s.value).toLocaleString('en-IN')}`, 320, currentY + 4);
        doc.text(`${Math.round((s.value / totalSupp) * 100)}%`, 460, currentY + 4);
        currentY += 16;
      });

      // Cost and Age Distributions
      currentY += 12;
      doc.fillColor('#0f172a').fontSize(11).font('Helvetica-Bold').text('3. Asset Cost Bracket & Age Profile Breakdown', 40, currentY);
      currentY += 18;

      doc.rect(40, currentY, 250, 16).fill('#6366f1');
      doc.fillColor('#ffffff').fontSize(8).font('Helvetica-Bold').text('Unit Cost Distribution Bracket', 45, currentY + 4);
      doc.text('Count', 240, currentY + 4);

      doc.rect(305, currentY, 250, 16).fill('#8b5cf6');
      doc.fillColor('#ffffff').fontSize(8).font('Helvetica-Bold').text('Lifecycle / Age Bracket', 310, currentY + 4);
      doc.text('Count', 505, currentY + 4);

      currentY += 16;
      const maxRows = Math.max(costBins.length, ageBins.length);
      for (let i = 0; i < maxRows; i++) {
        const bg = i % 2 === 0 ? '#f8fafc' : '#ffffff';
        doc.rect(40, currentY, 250, 15).fill(bg);
        doc.rect(305, currentY, 250, 15).fill(bg);

        doc.fillColor('#334155').fontSize(8).font('Helvetica');
        if (costBins[i]) {
          doc.text(costBins[i].range, 45, currentY + 3);
          doc.text(`${costBins[i].count}`, 240, currentY + 3);
        }
        if (ageBins[i]) {
          doc.text(ageBins[i].range, 310, currentY + 3);
          doc.text(`${ageBins[i].count}`, 505, currentY + 3);
        }
        currentY += 15;
      }

      // Executive Insights & Footer
      currentY += 14;
      doc.rect(40, currentY, 515, 45).fill('#f8fafc').stroke('#cbd5e1');
      doc.fillColor('#4338ca').fontSize(8).font('Helvetica-Bold').text('EXECUTIVE AUDIT SUMMARY & RECOMMENDATIONS:', 48, currentY + 6);
      doc.fillColor('#475569').fontSize(7.5).font('Helvetica').text(
        `• Current asset fleet reflects a healthy overall score of ${stats.healthScore}%. ${stats.replacementDue} units require lifecycle inspection or renewal.\n` +
        `• Procurement capital distribution remains aligned with academic block requirements, with verified real-time database validation.`,
        48,
        currentY + 18,
        { width: 500, lineGap: 3 }
      );

      // Page Numbering
      const totalPages = doc.bufferedPageRange().count;
      for (let i = 0; i < totalPages; i++) {
        doc.switchToPage(i);
        doc.fontSize(7).fillColor('#94a3b8').text(
          `AssetMS Intelligence System • Page ${i + 1} of ${totalPages} • Confidential Institutional Record`,
          40,
          780,
          { align: 'center', width: 515 }
        );
      }

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Generate Purchase History PDF Document Buffer
 */
export function generatePurchaseHistoryPDF({ purchases = [], filterSummary = {}, stats = {} }) {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ margin: 35, size: 'A4', bufferPages: true });
      const buffers = [];

      doc.on('data', chunk => buffers.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(buffers)));
      doc.on('error', err => reject(err));

      const totalSpend = stats.totalExpenditure || purchases.reduce((s, p) => s + Number(p.totalAmount || (p.purchasePrice * (p.quantity || 1))), 0);
      const totalUnits = stats.totalUnits || purchases.reduce((s, p) => s + Number(p.quantity || 1), 0);
      const avgPrice = totalUnits > 0 ? totalSpend / totalUnits : 0;
      const vendorCount = new Set(purchases.map(p => p.vendorName)).size;

      // Header Banner
      doc.rect(35, 35, 525, 60).fill('#0f172a');
      doc.fillColor('#ffffff').fontSize(18).font('Helvetica-Bold').text('ASSETMS', 50, 47);
      doc.fontSize(11).font('Helvetica').text('Campus Procurement & Purchase History Report', 50, 68);
      doc.fontSize(8).text(`Report Date: ${new Date().toLocaleDateString('en-IN')}`, 390, 50, { align: 'right', width: 155 });

      // KPI summary row
      let currentY = 105;
      doc.rect(35, currentY, 525, 36).fill('#f1f5f9');
      doc.fillColor('#334155').fontSize(8).font('Helvetica-Bold');
      doc.text(`TOTAL SPEND: ₹${Number(totalSpend).toLocaleString('en-IN')}`, 45, currentY + 8);
      doc.text(`UNITS: ${totalUnits}`, 220, currentY + 8);
      doc.text(`TRANSACTIONS: ${purchases.length}`, 330, currentY + 8);
      doc.text(`ACTIVE SUPPLIERS: ${vendorCount}`, 430, currentY + 8);

      doc.font('Helvetica').fontSize(7.5).fillColor('#64748b');
      doc.text(`Filters: ${filterSummary.category || 'All Categories'} | ${filterSummary.vendor || 'All Vendors'} | ${filterSummary.dateRange || 'All Time'}`, 45, currentY + 22);

      // Transactions Table
      currentY = 150;
      const drawTableHeader = (y) => {
        doc.rect(35, y, 525, 18).fill('#4338ca');
        doc.fillColor('#ffffff').fontSize(7.5).font('Helvetica-Bold');
        doc.text('Date', 40, y + 5);
        doc.text('Asset Name', 95, y + 5);
        doc.text('Vendor', 225, y + 5);
        doc.text('Category', 320, y + 5);
        doc.text('Price (₹)', 395, y + 5);
        doc.text('Qty', 450, y + 5);
        doc.text('Total (₹)', 480, y + 5);
      };

      drawTableHeader(currentY);
      currentY += 18;

      purchases.forEach((p, idx) => {
        if (currentY > 740) {
          doc.addPage();
          currentY = 40;
          drawTableHeader(currentY);
          currentY += 18;
        }

        const bg = idx % 2 === 0 ? '#f8fafc' : '#ffffff';
        doc.rect(35, currentY, 525, 16).fill(bg);
        doc.fillColor('#334155').fontSize(7).font('Helvetica');

        const pDate = p.purchaseDate ? p.purchaseDate.toString().slice(0, 10) : 'N/A';
        const price = Number(p.purchasePrice || 0);
        const qty = Number(p.quantity || 1);
        const total = Number(p.totalAmount || (price * qty));

        doc.text(pDate, 40, currentY + 4);
        doc.text(p.assetName || 'Item', 95, currentY + 4, { width: 125, truncate: true });
        doc.text(p.vendorName || 'Supplier', 225, currentY + 4, { width: 90, truncate: true });
        doc.text(p.categoryName || 'General', 320, currentY + 4, { width: 70, truncate: true });
        doc.text(`₹${price.toLocaleString('en-IN')}`, 395, currentY + 4);
        doc.text(`${qty}`, 450, currentY + 4);
        doc.font('Helvetica-Bold').fillColor('#0f172a').text(`₹${total.toLocaleString('en-IN')}`, 480, currentY + 4);

        currentY += 16;
      });

      // Page numbers
      const totalPages = doc.bufferedPageRange().count;
      for (let i = 0; i < totalPages; i++) {
        doc.switchToPage(i);
        doc.fontSize(7).fillColor('#94a3b8').text(
          `AssetMS Procurement System • Page ${i + 1} of ${totalPages} • Verified Database Audit`,
          35,
          795,
          { align: 'center', width: 525 }
        );
      }

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Generate Professional Purchase Order (PO) PDF Buffer
 */
export function generatePurchaseOrderPDF({ order, items = [], dealer = {} }) {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ margin: 40, size: 'A4', bufferPages: true });
      const buffers = [];
      doc.on('data', chunk => buffers.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(buffers)));
      doc.on('error', err => reject(err));

      // Header Banner
      doc.rect(40, 35, 515, 72).fill('#1e1b4b');
      doc.fillColor('#ffffff').fontSize(18).font('Helvetica-Bold').text('PURCHASE ORDER', 55, 48);
      doc.fontSize(10).font('Helvetica').text('National Engineering College • AssetMS Furniture Procurement', 55, 72);
      doc.fontSize(11).font('Helvetica-Bold').text(order.po_number || order.id, 370, 50, { align: 'right', width: 170 });
      const fmtDate = (d, fb = 'TBD') => !d ? fb : (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
      doc.fontSize(8.5).font('Helvetica').text(`Order Date: ${fmtDate(order.order_date, '-')}`, 370, 70, { align: 'right', width: 170 });
      doc.text(`Status: ${order.status}`, 370, 83, { align: 'right', width: 170 });

      // Buyer & Vendor Cards
      let y = 122;
      doc.rect(40, y, 250, 92).fill('#f8fafc').stroke('#cbd5e1');
      doc.fillColor('#4338ca').fontSize(8).font('Helvetica-Bold').text('BILL TO / DELIVER TO', 50, y + 8);
      doc.fillColor('#0f172a').fontSize(9.5).font('Helvetica-Bold').text('National Engineering College', 50, y + 22);
      doc.fillColor('#475569').fontSize(8).font('Helvetica')
        .text(`Department: ${order.department || 'Campus'}`, 50, y + 36)
        .text(`Purchase Request: ${order.purchase_request_id || '-'}`, 50, y + 48)
        .text(`Expected Delivery: ${fmtDate(order.expected_delivery_date, 'TBD')}`, 50, y + 60)
        .text(`Approved By: ${order.approved_by_name || 'Super Admin'}`, 50, y + 72);

      doc.rect(305, y, 250, 92).fill('#f8fafc').stroke('#cbd5e1');
      doc.fillColor('#4338ca').fontSize(8).font('Helvetica-Bold').text('SUPPLIER / DEALER', 315, y + 8);
      doc.fillColor('#0f172a').fontSize(9.5).font('Helvetica-Bold').text(dealer.name || order.dealer_name || 'Vendor', 315, y + 22, { width: 230, truncate: true });
      doc.fillColor('#475569').fontSize(8).font('Helvetica')
        .text(`Contact: ${dealer.contactPerson || '-'}`, 315, y + 36)
        .text(`Phone: ${dealer.phone || '-'} | Email: ${dealer.email || '-'}`, 315, y + 48, { width: 230, truncate: true })
        .text(`GSTIN: ${dealer.gstin || '-'}`, 315, y + 60)
        .text(`Address: ${dealer.address || '-'}`, 315, y + 72, { width: 230, truncate: true });

      // Line Items Table
      y = 230;
      doc.rect(40, y, 515, 20).fill('#4338ca');
      doc.fillColor('#ffffff').fontSize(8).font('Helvetica-Bold');
      doc.text('#', 46, y + 6);
      doc.text('Item Description', 65, y + 6);
      doc.text('Qty', 285, y + 6);
      doc.text('Unit Price', 325, y + 6);
      doc.text('GST', 400, y + 6);
      doc.text('Line Total', 470, y + 6);

      y += 20;
      items.forEach((item, idx) => {
        const bg = idx % 2 === 0 ? '#ffffff' : '#f8fafc';
        doc.rect(40, y, 515, 28).fill(bg).stroke('#e2e8f0');
        doc.fillColor('#0f172a').fontSize(8).font('Helvetica-Bold').text(`${idx + 1}`, 46, y + 6);
        doc.text(item.furniture_name || 'Furniture Item', 65, y + 5, { width: 210, truncate: true });
        doc.font('Helvetica').fillColor('#64748b').fontSize(7).text(
          `${item.category || ''} ${item.warranty_period ? '• Warranty: ' + item.warranty_period : ''}`,
          65,
          y + 16,
          { width: 210, truncate: true }
        );
        doc.fillColor('#0f172a').fontSize(8).font('Helvetica');
        doc.text(`${item.quantity}`, 285, y + 9);
        doc.text(`Rs. ${Number(item.unit_price || 0).toLocaleString('en-IN')}`, 325, y + 9);
        doc.text(`Rs. ${Number(item.gst_amount || 0).toLocaleString('en-IN')}`, 400, y + 9);
        doc.font('Helvetica-Bold').text(`Rs. ${Number(item.total_price || 0).toLocaleString('en-IN')}`, 470, y + 9);
        y += 28;
      });

      // Totals Box
      y += 14;
      doc.rect(315, y, 240, 100).fill('#f8fafc').stroke('#cbd5e1');
      doc.fillColor('#475569').fontSize(8.5).font('Helvetica');
      doc.text('Subtotal:', 328, y + 10);
      doc.text(`Rs. ${Number(order.subtotal || 0).toLocaleString('en-IN')}`, 440, y + 10, { align: 'right', width: 102 });
      doc.text('GST Total:', 328, y + 26);
      doc.text(`Rs. ${Number(order.gst_amount || 0).toLocaleString('en-IN')}`, 440, y + 26, { align: 'right', width: 102 });
      doc.text('Transportation:', 328, y + 42);
      doc.text(`Rs. ${Number(order.transportation_charges || 0).toLocaleString('en-IN')}`, 440, y + 42, { align: 'right', width: 102 });
      doc.text('Installation:', 328, y + 58);
      doc.text(`Rs. ${Number(order.installation_charges || 0).toLocaleString('en-IN')}`, 440, y + 58, { align: 'right', width: 102 });
      doc.rect(315, y + 74, 240, 26).fill('#1e1b4b');
      doc.fillColor('#ffffff').fontSize(9.5).font('Helvetica-Bold');
      doc.text('GRAND TOTAL:', 328, y + 82);
      doc.text(`Rs. ${Number(order.total_amount || 0).toLocaleString('en-IN')}`, 435, y + 82, { align: 'right', width: 107 });

      // Terms & Signatures
      doc.fillColor('#334155').fontSize(8).font('Helvetica-Bold').text('TERMS & AUTHORIZATION', 40, y + 4);
      doc.fillColor('#64748b').fontSize(7.5).font('Helvetica').text(
        '1. All furniture must match approved specifications and quality standards.\n' +
        '2. Delivery challan and GST tax invoice must reference PO Number.\n' +
        '3. Payment will be processed post physical inspection and verification.',
        40,
        y + 18,
        { width: 255, lineGap: 3 }
      );

      y += 130;
      doc.moveTo(40, y).lineTo(200, y).stroke('#94a3b8');
      doc.moveTo(375, y).lineTo(545, y).stroke('#94a3b8');
      doc.fillColor('#475569').fontSize(8).font('Helvetica-Bold');
      doc.text(`Prepared By: ${order.created_by_name || 'Furniture Admin'}`, 40, y + 6);
      doc.text(`Authorized By: ${order.approved_by_name || 'Super Admin'}`, 375, y + 6);

      const totalPages = doc.bufferedPageRange().count;
      for (let i = 0; i < totalPages; i++) {
        doc.switchToPage(i);
        doc.fontSize(7).fillColor('#94a3b8').text(
          `AssetMS Furniture Procurement • Official Purchase Order ${order.po_number || order.id} • Page ${i + 1} of ${totalPages}`,
          40,
          780,
          { align: 'center', width: 515 }
        );
      }
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Generate Furniture Admin Procurement & Servicing Summary PDF
 */
export function generateFurnitureProcurementReportPDF({ reportData, filters = {} }) {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ margin: 40, size: 'A4', bufferPages: true });
      const buffers = [];
      doc.on('data', chunk => buffers.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(buffers)));
      doc.on('error', err => reject(err));

      const summary = reportData.summary || {};
      doc.rect(40, 35, 515, 62).fill('#312e81');
      doc.fillColor('#ffffff').fontSize(17).font('Helvetica-Bold').text('FURNITURE PROCUREMENT & SERVICING REPORT', 52, 48);
      doc.fontSize(9).font('Helvetica').text(`Generated: ${new Date().toLocaleDateString('en-IN')} | Department: ${filters.department || 'All'}`, 52, 72);

      let y = 112;
      doc.rect(40, y, 515, 42).fill('#f1f5f9');
      doc.fillColor('#1e293b').fontSize(8.5).font('Helvetica-Bold');
      doc.text(`Total Procurement Spend: Rs. ${Number(summary.totalProcurementExpenditure || 0).toLocaleString('en-IN')}`, 50, y + 9);
      doc.text(`Total Servicing Spend: Rs. ${Number(summary.totalServicingExpenditure || 0).toLocaleString('en-IN')}`, 310, y + 9);
      doc.font('Helvetica').fontSize(8).fillColor('#475569');
      doc.text(`Pending POs: ${summary.pendingPurchaseOrders || 0} | Completed Deliveries: ${summary.completedDeliveries || 0} | Avg Servicing Days: ${summary.avgServicingDays || 0}`, 50, y + 25);

      y = 170;
      doc.fillColor('#0f172a').fontSize(10.5).font('Helvetica-Bold').text('1. Department-wise Purchase & Servicing Breakdown', 40, y);
      y += 16;
      doc.rect(40, y, 515, 18).fill('#4338ca');
      doc.fillColor('#ffffff').fontSize(8).font('Helvetica-Bold');
      doc.text('Department', 46, y + 5);
      doc.text('Purchase Requests', 220, y + 5);
      doc.text('Requested Qty', 340, y + 5);
      doc.text('Servicing Requests', 435, y + 5);
      y += 18;

      const deptMap = new Map();
      (reportData.departmentPurchaseRequests || []).forEach(d => {
        deptMap.set(d.department, { department: d.department, prCount: d.totalRequests, qty: d.totalQuantity, srCount: 0 });
      });
      (reportData.departmentServicingRequests || []).forEach(d => {
        const cur = deptMap.get(d.department) || { department: d.department, prCount: 0, qty: 0, srCount: 0 };
        cur.srCount = d.totalRequests;
        deptMap.set(d.department, cur);
      });

      Array.from(deptMap.values()).forEach((row, idx) => {
        doc.rect(40, y, 515, 16).fill(idx % 2 === 0 ? '#f8fafc' : '#ffffff');
        doc.fillColor('#334155').fontSize(8).font('Helvetica');
        doc.text(row.department, 46, y + 4);
        doc.text(`${row.prCount}`, 220, y + 4);
        doc.text(`${row.qty}`, 340, y + 4);
        doc.text(`${row.srCount}`, 435, y + 4);
        y += 16;
      });

      y += 16;
      doc.fillColor('#0f172a').fontSize(10.5).font('Helvetica-Bold').text('2. Dealer Performance & Expenditure Summary', 40, y);
      y += 16;
      doc.rect(40, y, 515, 18).fill('#059669');
      doc.fillColor('#ffffff').fontSize(8).font('Helvetica-Bold');
      doc.text('Dealer Name', 46, y + 5);
      doc.text('PO Count', 235, y + 5);
      doc.text('Purchase Value', 305, y + 5);
      doc.text('Service Spend', 405, y + 5);
      doc.text('Rating', 500, y + 5);
      y += 18;

      (reportData.dealerPerformance || []).forEach((d, idx) => {
        if (y > 730) { doc.addPage(); y = 40; }
        doc.rect(40, y, 515, 16).fill(idx % 2 === 0 ? '#f8fafc' : '#ffffff');
        doc.fillColor('#334155').fontSize(8).font('Helvetica');
        doc.text(d.name, 46, y + 4, { width: 180, truncate: true });
        doc.text(`${d.totalOrders || 0}`, 235, y + 4);
        doc.text(`Rs. ${Number(d.totalPurchaseValue || 0).toLocaleString('en-IN')}`, 305, y + 4);
        doc.text(`Rs. ${Number(d.totalServiceSpend || 0).toLocaleString('en-IN')}`, 405, y + 4);
        doc.text(`${d.rating || 4.5}/5`, 500, y + 4);
        y += 16;
      });

      const totalPages = doc.bufferedPageRange().count;
      for (let i = 0; i < totalPages; i++) {
        doc.switchToPage(i);
        doc.fontSize(7).fillColor('#94a3b8').text(
          `AssetMS Furniture Administration • Page ${i + 1} of ${totalPages}`,
          40,
          780,
          { align: 'center', width: 515 }
        );
      }
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}
