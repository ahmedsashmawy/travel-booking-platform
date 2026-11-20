import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiConsumes,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentAuth, Roles } from '../../common/auth/auth.decorators';
import type { AuthContext } from '../../common/auth/auth.decorators';
import { MediaUpload } from '../media/media.module';
import { UploadedMediaFile } from '../media/media.types';
import { AirlinesService } from './airlines.service';
import {
  CreateAirlineDto,
  ExtraBaggagePolicyDto,
  SetCancellationPolicyDto,
  UpdateAirlineDto,
} from './dto/airline.dto';

/**
 * FLT-01 profile routes, the two policy writers and the airline logo. The logo
 * route is this lane's subresource but P2's GEN-08 service owns the validation,
 * the 5 MB cap, the one-logo cap and the storage; this controller adds none of
 * those rules and no second upload path.
 */
@ApiTags('Flights')
@ApiCookieAuth('access')
@Controller('airlines')
export class AirlinesController {
  constructor(private readonly airlines: AirlinesService) {}

  @Post()
  @Roles('admin')
  @ApiOperation({ summary: 'FLT-01: create an airline profile (admin)' })
  @ApiCreatedResponse({ description: 'The created profile; tiers empty, policyVersion 1.' })
  @ApiBadRequestResponse({ description: 'VALIDATION_FAILED' })
  @ApiConflictResponse({ description: 'DUPLICATE airline code' })
  @ApiForbiddenResponse({ description: 'FORBIDDEN (not an admin)' })
  create(@Body() dto: CreateAirlineDto) {
    return this.airlines.create(dto);
  }

  @Get(':id')
  @ApiOperation({ summary: 'FLT-01: read an airline profile' })
  @ApiOkResponse({ description: 'The airline profile.' })
  @ApiNotFoundResponse({ description: 'NOT_FOUND' })
  get(@Param('id') id: string) {
    return this.airlines.getById(id);
  }

  @Patch(':id')
  @Roles('moderator')
  @ApiOperation({ summary: 'FLT-01: edit your own airline profile (owning moderator)' })
  @ApiOkResponse({ description: 'The updated profile.' })
  @ApiForbiddenResponse({ description: 'FORBIDDEN (not the owning moderator)' })
  @ApiConflictResponse({ description: 'DUPLICATE airline code' })
  update(@Param('id') id: string, @Body() dto: UpdateAirlineDto, @CurrentAuth() auth: AuthContext) {
    return this.airlines.update(id, dto, auth);
  }

  @Post(':id/logo')
  @Roles('moderator')
  @UseInterceptors(MediaUpload())
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'FLT-01, GEN-08: upload your airline logo (JPEG/PNG, 5 MB, one per airline)' })
  @ApiBody({
    description: 'One image in the field named "file".',
    schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } },
  })
  @ApiCreatedResponse({
    description: 'The profile with its new logoUrl and the stored file details.',
    schema: {
      example: {
        id: '66f1c0a1b2c3d4e5f6071840',
        name: 'EgyptAir',
        code: 'MS',
        logoUrl: 'http://localhost:3000/uploads/airline/66f1c0a1b2c3d4e5f6071840/1700000000000-a1b2c3.jpg',
        logo: { mime: 'image/jpeg', sizeBytes: 12034, createdAt: '2026-11-20T09:00:00.000Z' },
      },
    },
  })
  @ApiBadRequestResponse({ description: 'UPLOAD_REJECTED (type, size, missing file, or a second logo)' })
  @ApiForbiddenResponse({ description: 'FORBIDDEN (not the owning moderator)' })
  @ApiNotFoundResponse({ description: 'NOT_FOUND' })
  uploadLogo(
    @Param('id') id: string,
    @UploadedFile() file: UploadedMediaFile | undefined,
    @CurrentAuth() auth: AuthContext,
  ) {
    return this.airlines.setLogo(id, file, auth);
  }

  @Delete(':id/logo')
  @Roles('moderator')
  @ApiOperation({ summary: 'FLT-01, GEN-08: remove your airline logo (owning moderator)' })
  @ApiOkResponse({ description: 'Logo removed (`{ deleted: true }`).' })
  @ApiForbiddenResponse({ description: 'FORBIDDEN (not the owning moderator)' })
  @ApiNotFoundResponse({ description: 'NOT_FOUND' })
  removeLogo(@Param('id') id: string, @CurrentAuth() auth: AuthContext) {
    return this.airlines.removeLogo(id, auth);
  }

  @Put(':id/baggage-policy')
  @Roles('moderator')
  @ApiOperation({ summary: 'FLT-04, FLT-08: set the baggage policy (owning moderator)' })
  @ApiOkResponse({ description: 'The policy and the incremented policyVersion.' })
  @ApiBadRequestResponse({ description: 'VALIDATION_FAILED (extra-bag price must be > 0)' })
  @ApiForbiddenResponse({ description: 'FORBIDDEN (not the owning moderator)' })
  setBaggagePolicy(
    @Param('id') id: string,
    @Body() dto: ExtraBaggagePolicyDto,
    @CurrentAuth() auth: AuthContext,
  ) {
    return this.airlines.setBaggagePolicy(id, dto, auth);
  }

  @Put(':id/cancellation-policy')
  @Roles('moderator')
  @ApiOperation({ summary: 'FLT-09: set cancellation tiers (owning moderator)' })
  @ApiOkResponse({ description: 'The tiers and the incremented policyVersion.' })
  @ApiBadRequestResponse({ description: 'VALIDATION_FAILED (duplicate thresholds)' })
  @ApiForbiddenResponse({ description: 'FORBIDDEN (not the owning moderator)' })
  setCancellationPolicy(
    @Param('id') id: string,
    @Body() dto: SetCancellationPolicyDto,
    @CurrentAuth() auth: AuthContext,
  ) {
    return this.airlines.setCancellationPolicy(id, dto, auth);
  }
}
