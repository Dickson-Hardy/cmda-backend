import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { AllAdminRoles } from '../admin/admin.constant';
import { Roles } from '../auth/decorators/roles.decorator';
import { IMAGE_UPLOAD_OPTIONS } from '../_common/image-upload-options';
import { CopyReceiptDesignDto, UpdateReceiptSettingsDto } from './dto/update-receipt-settings.dto';
import { ReceiptAssetType, ReceiptSettingsService } from './receipt-settings.service';
import { resolveProfileKey } from './receipt-settings.schema';

@ApiTags('Receipt Settings')
@Controller('admin/receipt-settings')
export class ReceiptSettingsController {
  constructor(private readonly receiptSettingsService: ReceiptSettingsService) {}

  @Get()
  @Roles(AllAdminRoles)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get all receipt design & signature profiles (Nigeria/Global × Subscription/Donation)' })
  getSettings() {
    return this.receiptSettingsService.getAllProfiles();
  }

  @Patch()
  @Roles(AllAdminRoles)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update a specific receipt profile' })
  @ApiBody({ type: UpdateReceiptSettingsDto })
  updateSettings(@Query('profile') profile: string, @Body() dto: UpdateReceiptSettingsDto) {
    return this.receiptSettingsService.updateProfile(profile, dto);
  }

  @Post('copy-design')
  @Roles(AllAdminRoles)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Copy design (colors, layout, logo, template, optionally signature) to other receipt profiles' })
  @ApiBody({ type: CopyReceiptDesignDto })
  copyDesign(@Body() dto: CopyReceiptDesignDto) {
    return this.receiptSettingsService.copyDesignToProfiles(dto);
  }

  @Post('upload/:assetType')
  @Roles(AllAdminRoles)
  @ApiBearerAuth()
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Upload logo, signature, or custom background template for a receipt profile' })
  @UseInterceptors(FileInterceptor('file', IMAGE_UPLOAD_OPTIONS))
  uploadAsset(
    @Param('assetType') assetType: ReceiptAssetType,
    @Query('profile') profile: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.receiptSettingsService.uploadAsset(assetType, profile, file);
  }

  @Delete('asset/:assetType')
  @Roles(AllAdminRoles)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Remove uploaded logo, signature, or background template for a receipt profile' })
  removeAsset(@Param('assetType') assetType: ReceiptAssetType, @Query('profile') profile: string) {
    return this.receiptSettingsService.removeAsset(assetType, profile);
  }

  @Post('reset')
  @Roles(AllAdminRoles)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Reset a specific receipt profile back to defaults' })
  resetToDefaults(@Query('profile') profile: string) {
    return this.receiptSettingsService.resetProfileToDefaults(profile);
  }

  @Get('preview-pdf')
  @Roles(AllAdminRoles)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Download sample preview PDF using the specified receipt profile' })
  async previewPdf(
    @Res() res: Response,
    @Query('profile') profile?: string,
    @Query('type') type?: 'donation' | 'subscription',
    @Query('region') region?: 'nigeria' | 'global',
  ) {
    const resolvedProfile =
      profile ||
      resolveProfileKey(
        region === 'global' ? 'global' : 'nigeria',
        type === 'donation' ? 'donation' : 'subscription',
      );
    const pdfBuffer = await this.receiptSettingsService.generatePreviewPdf(resolvedProfile);

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="cmda-receipt-preview-${resolvedProfile}.pdf"`,
    );
    res.setHeader('Content-Length', pdfBuffer.length.toString());
    res.setHeader('Cache-Control', 'private, no-cache, no-store, must-revalidate');
    res.send(pdfBuffer);
  }
}
