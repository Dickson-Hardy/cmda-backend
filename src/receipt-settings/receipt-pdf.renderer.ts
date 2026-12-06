import { Logger } from '@nestjs/common';
import axios from 'axios';
import * as PDFDocument from 'pdfkit';
import {
  getDefaultProfileSettings,
  ReceiptProfileSettings,
  resolveProfileKey,
} from './receipt-settings.schema';

export interface ReceiptLineItem {
  date: string;
  description: string;
  amount: string;
  isMetaRow?: boolean;
}

export interface ReceiptRenderPayload {
  kind: 'donation' | 'subscription';
  invoiceNo: string;
  transactionDate: string;
  payeeSectionLabel: string;
  payeeName: string;
  payeeEmail: string;
  payeeMeta?: string;
  isPaid: boolean;
  isGlobal: boolean;
  currencySymbol: string;
  totalAmountFormatted: string;
  items: ReceiptLineItem[];
}

const logger = new Logger('ReceiptPdfRenderer');

function toPdfKitCompatibleImageUrl(url: string): string {
  if (!url) return '';
  // Cloudinary supports on-the-fly PNG conversion so WebP/GIF uploads always work in PDFKit
  if (url.includes('res.cloudinary.com') && url.includes('/upload/') && !url.includes('/upload/f_png')) {
    return url.replace('/upload/', '/upload/f_png/');
  }
  return url;
}

async function fetchImageBuffer(url?: string): Promise<Buffer | null> {
  if (!url) return null;
  try {
    if (url.startsWith('data:image/')) {
      const base64 = url.split(',')[1];
      return base64 ? Buffer.from(base64, 'base64') : null;
    }
    const targetUrl = toPdfKitCompatibleImageUrl(url);
    const response = await axios.get<ArrayBuffer>(targetUrl, {
      responseType: 'arraybuffer',
      timeout: 8000,
    });
    const buffer = Buffer.from(response.data);
    return buffer.length > 0 ? buffer : null;
  } catch (error) {
    logger.warn(`Could not load receipt asset image (${url}): ${(error as Error)?.message}`);
    return null;
  }
}

export async function renderReceiptPdf(
  payload: ReceiptRenderPayload,
  customSettings?: Partial<ReceiptProfileSettings>,
): Promise<Buffer> {
  const defaultProfile = getDefaultProfileSettings(
    resolveProfileKey(payload.isGlobal, payload.kind),
  );
  const settings: ReceiptProfileSettings = {
    ...defaultProfile,
    ...(customSettings || {}),
  };

  const [logoBuffer, templateBuffer, signatureBuffer] = await Promise.all([
    settings.showLogo && settings.logoUrl ? fetchImageBuffer(settings.logoUrl) : Promise.resolve(null),
    settings.backgroundTemplateUrl ? fetchImageBuffer(settings.backgroundTemplateUrl) : Promise.resolve(null),
    settings.showSignatureImage && settings.signatureUrl
      ? fetchImageBuffer(settings.signatureUrl)
      : Promise.resolve(null),
  ]);

  const address = {
    street: settings.street || defaultProfile.street,
    city: settings.city || defaultProfile.city,
    phone: settings.phone || defaultProfile.phone,
    email: settings.email || defaultProfile.email,
    email2: settings.email2 || defaultProfile.email2,
    orgName: settings.orgName || defaultProfile.orgName,
    orgShort: settings.orgShort || defaultProfile.orgShort,
  };

  const primary = settings.primaryColor || defaultProfile.primaryColor;
  const accent = settings.accentColor || defaultProfile.accentColor;
  const layout = settings.layoutTemplate || 'classic';
  const titleText = settings.receiptTitle || defaultProfile.receiptTitle;

  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({
        size: 'A4',
        margins: { top: 0, bottom: 0, left: 0, right: 0 },
      });

      const chunks: Buffer[] = [];
      doc.on('data', (chunk) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const pageWidth = doc.page.width;
      const pageHeight = doc.page.height;
      const margin = 50;

      // ===== OPTIONAL UPLOADED BACKGROUND TEMPLATE / LETTERHEAD =====
      if (templateBuffer) {
        try {
          doc.save();
          doc.opacity(0.16);
          doc.image(templateBuffer, 0, 0, { width: pageWidth, height: pageHeight });
          doc.restore();
        } catch (err) {
          logger.warn(`Skipping invalid template image in PDF: ${(err as Error)?.message}`);
        }
      }

      // ===== HEADER / TOP CHROME BY TEMPLATE =====
      let y = 40;
      if (layout === 'modern') {
        doc.rect(0, 0, pageWidth, 108).fill(primary);
        doc.rect(0, 108, pageWidth, 6).fill(accent);

        if (logoBuffer) {
          try {
            doc.image(logoBuffer, margin, 22, { fit: [64, 64] });
          } catch (err) {
            logger.warn(`Skipping invalid logo image: ${(err as Error)?.message}`);
          }
        }

        const titleX = logoBuffer ? margin + 78 : margin;
        doc.fillColor('#FFFFFF').fontSize(22).font('Helvetica-Bold').text(titleText, titleX, 32, {
          width: 260,
        });
        doc.fontSize(9).font('Helvetica').text(address.orgShort, titleX, 62);

        doc.fillColor('#FFFFFF').fontSize(8).font('Helvetica-Bold');
        doc.text(address.orgName, pageWidth - 220, 26, { width: 170, align: 'right' });
        y = 132;
      } else if (layout === 'minimal') {
        doc.rect(0, 0, pageWidth, 6).fill(primary);
        if (logoBuffer) {
          try {
            doc.image(logoBuffer, margin, 24, { fit: [54, 54] });
          } catch (err) {
            logger.warn(`Skipping invalid logo image: ${(err as Error)?.message}`);
          }
        }
        const titleX = logoBuffer ? margin + 68 : margin;
        doc.fillColor(primary).fontSize(22).font('Helvetica-Bold').text(titleText, titleX, 34, {
          width: 270,
        });
        doc.fillColor('#444444').fontSize(8).font('Helvetica-Bold');
        doc.text(address.orgName, pageWidth - 220, 28, { width: 170, align: 'right' });
        doc.fontSize(7).font('Helvetica').text(address.orgShort, pageWidth - 220, 62, {
          width: 170,
          align: 'right',
        });
        doc
          .moveTo(margin, 90)
          .lineTo(pageWidth - margin, 90)
          .strokeColor('#E5E7EB')
          .lineWidth(1)
          .stroke();
        y = 108;
      } else {
        doc.rect(0, 0, pageWidth, 18).fill(primary);
        if (logoBuffer) {
          try {
            doc.image(logoBuffer, margin, 30, { fit: [52, 52] });
          } catch (err) {
            logger.warn(`Skipping invalid logo image: ${(err as Error)?.message}`);
          }
        }
        const titleX = logoBuffer ? margin + 64 : margin;
        doc.fillColor('#000000');
        doc
          .fontSize(logoBuffer ? 22 : 26)
          .font('Helvetica-Bold')
          .text(titleText, titleX, 40, { width: 275 });

        doc.fontSize(8).font('Helvetica-Bold');
        doc.text(address.orgName, pageWidth - 220, 40, { width: 170, align: 'right' });
        doc
          .fontSize(7)
          .text(address.orgShort, pageWidth - 220, 75, { width: 170, align: 'right' });
        y = 102;
      }

      // ===== DATE AND INVOICE =====
      doc.fontSize(11).font('Helvetica-Bold').fillColor('#000000');
      doc.text('Date:', margin, y);
      doc.font('Helvetica').text(payload.transactionDate, margin + 35, y);
      doc
        .moveTo(margin + 35, y + 14)
        .lineTo(margin + 150, y + 14)
        .strokeColor('#000000')
        .lineWidth(0.8)
        .stroke();

      y += 24;
      doc.font('Helvetica-Bold').text('No. Invoice :', margin, y);
      doc.font('Helvetica').text(payload.invoiceNo, margin + 70, y);
      doc
        .moveTo(margin + 70, y + 14)
        .lineTo(margin + 230, y + 14)
        .strokeColor('#000000')
        .lineWidth(0.8)
        .stroke();

      // ===== PAYEE DETAILS SECTION =====
      y += 42;
      const payeeY = y;
      doc.fontSize(15).font('Helvetica-Bold').fillColor(layout === 'minimal' ? primary : '#000000');
      doc.text(payload.payeeSectionLabel, margin, y);

      y += 22;
      doc.fillColor('#000000').fontSize(13).font('Helvetica-Bold').text(payload.payeeName, margin, y);

      y += 19;
      doc.fontSize(12).font('Helvetica').text(payload.payeeEmail, margin, y);

      if (payload.payeeMeta) {
        y += 18;
        doc.fontSize(10).font('Helvetica').fillColor('#333333').text(payload.payeeMeta, margin, y);
      }

      // ===== STATUS BADGE =====
      const statusX = pageWidth - 140;
      const statusY = payeeY;
      const statusWidth = 90;
      const statusHeight = 26;
      const statusColor = payload.isPaid ? accent : '#F59E0B';
      doc.roundedRect(statusX, statusY, statusWidth, statusHeight, 5).fill(statusColor);
      doc.fillColor('#FFFFFF').fontSize(10).font('Helvetica-Bold');
      doc.text(payload.isPaid ? 'PAID' : 'PENDING', statusX, statusY + 8, {
        width: statusWidth,
        align: 'center',
      });

      // ===== ITEMS TABLE =====
      y = Math.max(y + 34, 265);
      const tableLeft = margin;
      const tableWidth = pageWidth - margin * 2;
      const col1Width = 95;
      const col3Width = 125;
      const col2Width = tableWidth - col1Width - col3Width;
      const rowHeight = 34;

      const tableHeaderBg = layout === 'minimal' ? '#F3F4F6' : accent;
      const tableHeaderFg = layout === 'minimal' ? '#111827' : '#FFFFFF';
      doc.rect(tableLeft, y, tableWidth, rowHeight).fill(tableHeaderBg);
      doc.fillColor(tableHeaderFg).fontSize(11).font('Helvetica-Bold');
      doc.text('Date', tableLeft + 14, y + 11);
      doc.text('Item Description', tableLeft + col1Width + 16, y + 11);
      doc.text('Amount', tableLeft + col1Width + col2Width + 10, y + 11, {
        width: col3Width - 20,
        align: 'right',
      });

      y += rowHeight;
      for (const item of payload.items) {
        doc
          .strokeColor('#c1c1c1')
          .lineWidth(0.75)
          .rect(tableLeft, y, col1Width, rowHeight)
          .stroke();
        doc.rect(tableLeft + col1Width, y, col2Width, rowHeight).stroke();
        doc.rect(tableLeft + col1Width + col2Width, y, col3Width, rowHeight).stroke();

        doc
          .fillColor('#000000')
          .font(item.isMetaRow ? 'Helvetica' : 'Helvetica-Bold')
          .fontSize(item.isMetaRow ? 10 : 11);
        doc.text(item.date, tableLeft + 14, y + 11);
        doc.text(item.description, tableLeft + col1Width + 16, y + 11, {
          width: col2Width - 32,
          align: 'center',
        });
        doc.text(item.amount, tableLeft + col1Width + col2Width + 10, y + 11, {
          width: col3Width - 20,
          align: 'right',
        });
        y += rowHeight;
      }

      if (y < 470) {
        doc.rect(tableLeft, y, col1Width, rowHeight).stroke('#c1c1c1');
        doc.rect(tableLeft + col1Width, y, col2Width, rowHeight).stroke('#c1c1c1');
        doc.rect(tableLeft + col1Width + col2Width, y, col3Width, rowHeight).stroke('#c1c1c1');
        y += rowHeight;
      }

      // ===== THANK YOU + TOTAL + SIGNATURE =====
      const thankYouY = Math.min(y + 42, pageHeight - 255);

      doc.fontSize(28).font('Helvetica-Bold').fillColor(layout === 'minimal' ? primary : '#000000');
      doc.text(settings.thankYouHeading || 'THANK YOU!', margin, thankYouY);

      doc.fontSize(9.5).font('Helvetica-Bold').fillColor('#111827');
      let contactY = thankYouY + 44;
      doc.text(`Address - ${address.street}`, margin, contactY);
      contactY += 14;
      doc.text(address.city, margin, contactY);
      contactY += 14;
      doc.text(`Phone - ${address.phone}`, margin, contactY);
      contactY += 14;
      doc.text(`Email - ${address.email}`, margin, contactY);
      contactY += 14;
      doc.text(address.email2, margin, contactY);

      const totalBoxX = pageWidth - 210;
      const totalBoxY = thankYouY;
      const totalBoxWidth = 160;
      const totalBoxHeight = 62;

      doc
        .rect(totalBoxX, totalBoxY, totalBoxWidth, totalBoxHeight)
        .fillAndStroke('#efebe7', '#2c2c2c');
      doc.fillColor('#000000').fontSize(13).font('Helvetica-Bold');
      doc.text('Total:', totalBoxX + 14, totalBoxY + 10);
      doc.fontSize(20).font('Helvetica-Bold');
      doc.text(`${payload.currencySymbol} ${payload.totalAmountFormatted}`, totalBoxX + 14, totalBoxY + 31, {
        width: totalBoxWidth - 28,
      });

      const sigX = pageWidth - 220;
      const sigLineY = thankYouY + 132;

      if (signatureBuffer) {
        try {
          doc.image(signatureBuffer, sigX + 15, sigLineY - 54, {
            fit: [140, 48],
            align: 'center',
            valign: 'bottom',
          });
        } catch (err) {
          logger.warn(`Skipping invalid signature image in PDF: ${(err as Error)?.message}`);
        }
      }

      doc
        .moveTo(sigX, sigLineY)
        .lineTo(sigX + 170, sigLineY)
        .strokeColor('#2c2c2c')
        .lineWidth(1)
        .stroke();

      doc.fontSize(13).font('Helvetica-Oblique').fillColor('#000000');
      doc.text(settings.signatoryName || defaultProfile.signatoryName, sigX, sigLineY + 7, {
        width: 170,
        align: 'center',
      });
      if (settings.signatoryTitle) {
        doc.fontSize(9).font('Helvetica').fillColor('#555555');
        doc.text(settings.signatoryTitle, sigX, sigLineY + 24, {
          width: 170,
          align: 'center',
        });
      }

      if (settings.footerNote) {
        doc.fontSize(8.5).font('Helvetica').fillColor('#666666');
        doc.text(settings.footerNote, margin, pageHeight - 54, {
          width: pageWidth - margin * 2,
          align: 'center',
        });
      }

      if (layout === 'minimal') {
        doc.rect(0, pageHeight - 8, pageWidth, 8).fill(primary);
      } else {
        doc.rect(0, pageHeight - 36, pageWidth, 18).fill(accent);
        doc.rect(0, pageHeight - 18, pageWidth, 18).fill(primary);
      }

      doc.end();
    } catch (error) {
      logger.error('Error generating PDF receipt', error);
      reject(error);
    }
  });
}
