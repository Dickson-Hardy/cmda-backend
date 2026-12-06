import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { CloudinaryService } from '../cloudinary/cloudinary.service';
import { ISuccessResponse } from '../_global/interface/success-response';
import {
  getDefaultProfileSettings,
  isValidProfileKey,
  RECEIPT_PROFILE_KEYS,
  ReceiptProfileKey,
  ReceiptProfileSettings,
  ReceiptSettings,
} from './receipt-settings.schema';
import { CopyReceiptDesignDto, UpdateReceiptSettingsDto } from './dto/update-receipt-settings.dto';
import { renderReceiptPdf } from './receipt-pdf.renderer';

export type ReceiptAssetType = 'logo' | 'signature' | 'template';

const ASSET_FIELDS: Record<
  ReceiptAssetType,
  { urlField: keyof ReceiptProfileSettings; publicIdField: keyof ReceiptProfileSettings }
> = {
  logo: { urlField: 'logoUrl', publicIdField: 'logoPublicId' },
  signature: { urlField: 'signatureUrl', publicIdField: 'signaturePublicId' },
  template: { urlField: 'backgroundTemplateUrl', publicIdField: 'backgroundTemplatePublicId' },
};

@Injectable()
export class ReceiptSettingsService {
  private readonly logger = new Logger(ReceiptSettingsService.name);

  constructor(
    @InjectModel(ReceiptSettings.name)
    private readonly receiptSettingsModel: Model<ReceiptSettings>,
    private readonly cloudinaryService: CloudinaryService,
  ) {}

  private normalizeProfileKey(profile?: string): ReceiptProfileKey {
    if (!profile) return 'nigeria_subscription';
    if (!isValidProfileKey(profile)) {
      throw new BadRequestException(
        `Invalid receipt profile "${profile}". Expected one of: ${RECEIPT_PROFILE_KEYS.join(', ')}`,
      );
    }
    return profile;
  }

  async getProfileSettings(profileKey: ReceiptProfileKey): Promise<ReceiptProfileSettings> {
    const defaults = getDefaultProfileSettings(profileKey);
    const doc = await this.receiptSettingsModel.findOne({ key: profileKey }).lean().exec();
    return {
      ...defaults,
      ...(doc || {}),
      key: profileKey,
      region: defaults.region,
      purpose: defaults.purpose,
    };
  }

  async getAllProfiles(): Promise<ISuccessResponse> {
    const docs = await this.receiptSettingsModel
      .find({ key: { $in: RECEIPT_PROFILE_KEYS } })
      .lean()
      .exec();
    const byKey = new Map(docs.map((doc) => [doc.key, doc]));

    const profiles = {} as Record<ReceiptProfileKey, ReceiptProfileSettings>;
    for (const key of RECEIPT_PROFILE_KEYS) {
      const defaults = getDefaultProfileSettings(key);
      profiles[key] = {
        ...defaults,
        ...(byKey.get(key) || {}),
        key,
        region: defaults.region,
        purpose: defaults.purpose,
      };
    }

    return {
      success: true,
      message: 'Receipt settings fetched successfully',
      data: { profiles },
    };
  }

  async updateProfile(
    profile: string | undefined,
    dto: UpdateReceiptSettingsDto,
  ): Promise<ISuccessResponse> {
    const profileKey = this.normalizeProfileKey(profile);
    const defaults = getDefaultProfileSettings(profileKey);

    const updated = await this.receiptSettingsModel
      .findOneAndUpdate(
        { key: profileKey },
        {
          $set: { ...dto, region: defaults.region, purpose: defaults.purpose },
          $setOnInsert: { key: profileKey },
        },
        { new: true, upsert: true, setDefaultsOnInsert: true },
      )
      .lean()
      .exec();

    return {
      success: true,
      message: 'Receipt profile updated successfully',
      data: {
        ...defaults,
        ...(updated || {}),
        key: profileKey,
      },
    };
  }

  async uploadAsset(
    assetType: ReceiptAssetType,
    profile: string | undefined,
    file: Express.Multer.File,
  ): Promise<ISuccessResponse> {
    if (!ASSET_FIELDS[assetType]) {
      throw new BadRequestException('Invalid asset type. Expected logo, signature, or template.');
    }
    if (!file) {
      throw new BadRequestException('Please select an image file to upload.');
    }

    const profileKey = this.normalizeProfileKey(profile);
    const defaults = getDefaultProfileSettings(profileKey);
    const current = await this.getProfileSettings(profileKey);
    const { urlField, publicIdField } = ASSET_FIELDS[assetType];
    const oldPublicId = current[publicIdField] as string;

    const uploaded = await this.cloudinaryService.uploadFile(
      file,
      `cmda-receipts/${profileKey}/${assetType}`,
    );
    if (!('secure_url' in uploaded) || !uploaded.secure_url) {
      throw new BadRequestException('Failed to upload receipt image');
    }

    const updateFields: Record<string, unknown> = {
      [urlField]: uploaded.secure_url,
      [publicIdField]: uploaded.public_id || '',
      region: defaults.region,
      purpose: defaults.purpose,
    };
    if (assetType === 'logo') updateFields.showLogo = true;
    if (assetType === 'signature') updateFields.showSignatureImage = true;

    const updated = await this.receiptSettingsModel
      .findOneAndUpdate(
        { key: profileKey },
        { $set: updateFields, $setOnInsert: { key: profileKey } },
        { new: true, upsert: true, setDefaultsOnInsert: true },
      )
      .lean()
      .exec();

    if (oldPublicId) {
      const stillReferenced = await this.receiptSettingsModel.exists({
        key: { $ne: profileKey },
        [publicIdField]: oldPublicId,
      });
      if (!stillReferenced) {
        try {
          await this.cloudinaryService.deleteFile(oldPublicId);
        } catch (err) {
          this.logger.warn(`Failed to delete previous Cloudinary asset ${oldPublicId}: ${(err as Error)?.message}`);
        }
      }
    }

    return {
      success: true,
      message: `Receipt ${assetType} uploaded successfully`,
      data: {
        ...defaults,
        ...(updated || {}),
        key: profileKey,
      },
    };
  }

  async removeAsset(
    assetType: ReceiptAssetType,
    profile: string | undefined,
  ): Promise<ISuccessResponse> {
    if (!ASSET_FIELDS[assetType]) {
      throw new BadRequestException('Invalid asset type. Expected logo, signature, or template.');
    }

    const profileKey = this.normalizeProfileKey(profile);
    const defaults = getDefaultProfileSettings(profileKey);
    const current = await this.getProfileSettings(profileKey);
    const { urlField, publicIdField } = ASSET_FIELDS[assetType];
    const oldPublicId = current[publicIdField] as string;

    const updated = await this.receiptSettingsModel
      .findOneAndUpdate(
        { key: profileKey },
        {
          $set: {
            [urlField]: '',
            [publicIdField]: '',
            region: defaults.region,
            purpose: defaults.purpose,
          },
          $setOnInsert: { key: profileKey },
        },
        { new: true, upsert: true, setDefaultsOnInsert: true },
      )
      .lean()
      .exec();

    if (oldPublicId) {
      const stillReferenced = await this.receiptSettingsModel.exists({
        key: { $ne: profileKey },
        [publicIdField]: oldPublicId,
      });
      if (!stillReferenced) {
        try {
          await this.cloudinaryService.deleteFile(oldPublicId);
        } catch (err) {
          this.logger.warn(`Failed to delete Cloudinary asset ${oldPublicId}: ${(err as Error)?.message}`);
        }
      }
    }

    return {
      success: true,
      message: `Receipt ${assetType} removed successfully`,
      data: {
        ...defaults,
        ...(updated || {}),
        key: profileKey,
      },
    };
  }

  async copyDesignToProfiles(dto: CopyReceiptDesignDto): Promise<ISuccessResponse> {
    const source = await this.getProfileSettings(dto.sourceProfile);
    const targets = dto.targetProfiles.filter((k) => k !== dto.sourceProfile);

    for (const targetKey of targets) {
      const targetDefaults = getDefaultProfileSettings(targetKey);
      const copyFields: Partial<ReceiptProfileSettings> = {
        layoutTemplate: source.layoutTemplate,
        primaryColor: source.primaryColor,
        accentColor: source.accentColor,
        logoUrl: source.logoUrl,
        logoPublicId: source.logoPublicId,
        showLogo: source.showLogo,
        backgroundTemplateUrl: source.backgroundTemplateUrl,
        backgroundTemplatePublicId: source.backgroundTemplatePublicId,
        region: targetDefaults.region,
        purpose: targetDefaults.purpose,
      };
      if (dto.includeSignature) {
        copyFields.signatureUrl = source.signatureUrl;
        copyFields.signaturePublicId = source.signaturePublicId;
        copyFields.showSignatureImage = source.showSignatureImage;
        copyFields.signatoryName = source.signatoryName;
        copyFields.signatoryTitle = source.signatoryTitle;
      }

      await this.receiptSettingsModel.findOneAndUpdate(
        { key: targetKey },
        { $set: copyFields, $setOnInsert: { key: targetKey } },
        { upsert: true, setDefaultsOnInsert: true },
      );
    }

    return this.getAllProfiles();
  }

  async resetProfileToDefaults(profile: string | undefined): Promise<ISuccessResponse> {
    const profileKey = this.normalizeProfileKey(profile);
    const defaults = getDefaultProfileSettings(profileKey);
    const { key: _key, ...resetData } = defaults;

    const updated = await this.receiptSettingsModel
      .findOneAndUpdate(
        { key: profileKey },
        { $set: resetData, $setOnInsert: { key: profileKey } },
        { new: true, upsert: true, setDefaultsOnInsert: true },
      )
      .lean()
      .exec();

    return {
      success: true,
      message: 'Receipt profile reset to defaults',
      data: {
        ...defaults,
        ...(updated || {}),
        key: profileKey,
      },
    };
  }

  async generatePreviewPdf(profile: string | undefined): Promise<Buffer> {
    const profileKey = this.normalizeProfileKey(profile);
    const settings = await this.getProfileSettings(profileKey);
    const now = new Date();
    const transactionDate = now.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
    const shortDate = now.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: '2-digit',
      year: '2-digit',
    });
    const isGlobal = settings.region === 'global';
    const isDonation = settings.purpose === 'donation';
    const currencySymbol = isGlobal ? '$' : 'NGN';

    if (isDonation) {
      return renderReceiptPdf(
        {
          kind: 'donation',
          invoiceNo: isGlobal ? 'CMDA-GLB-DON-001' : 'CMDA-NG-DON-001',
          transactionDate,
          payeeSectionLabel: 'PAYEE DETAILS',
          payeeName: 'Dr. Samuel Adeyemi',
          payeeEmail: 'samuel.adeyemi@example.org',
          isPaid: true,
          isGlobal,
          currencySymbol,
          totalAmountFormatted: isGlobal ? '250' : '50,000',
          items: [
            {
              date: shortDate,
              description: 'Medical Missions & Outreach',
              amount: `${currencySymbol} ${isGlobal ? '150' : '30,000'}`,
            },
            {
              date: shortDate,
              description: 'Student Fellowship Support',
              amount: `${currencySymbol} ${isGlobal ? '100' : '20,000'}`,
            },
          ],
        },
        settings,
      );
    }

    return renderReceiptPdf(
      {
        kind: 'subscription',
        invoiceNo: isGlobal ? 'CMDA-GLB-SUB-001' : 'CMDA-NG-SUB-001',
        transactionDate,
        payeeSectionLabel: 'MEMBER DETAILS',
        payeeName: 'Dr. Samuel Adeyemi',
        payeeEmail: 'samuel.adeyemi@example.org',
        payeeMeta: `Member ID: CMDA-DOC-2026 | ${isGlobal ? 'GlobalNetwork | UK/Europe' : 'Doctor | Lagos Chapter'}`,
        isPaid: true,
        isGlobal,
        currencySymbol,
        totalAmountFormatted: isGlobal ? '120' : '25,000',
        items: [
          {
            date: shortDate,
            description: isGlobal
              ? 'Global Network Annual Subscription'
              : 'Annual Membership Subscription',
            amount: `${currencySymbol} ${isGlobal ? '120' : '25,000'}`,
          },
          {
            date: 'Expiry:',
            description: `31/12/${now.getFullYear()}`,
            amount: 'Annual',
            isMetaRow: true,
          },
        ],
      },
      settings,
    );
  }
}
