import { Body, Controller, Delete, Get, HttpCode, Patch, Res } from '@nestjs/common';
import { ApiCookieAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { AuthContext, CurrentAuth, Roles } from '../../common/auth/auth.decorators';
import { clearAuthCookies } from '../auth/cookies';
import { UpdateMeDto } from './dto/update-me.dto';
import { USER_PROFILE_EXAMPLE } from './user-profile';
import { UsersService } from './users.service';

@ApiTags('Users')
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get('me')
  @ApiCookieAuth('access')
  @ApiOperation({ summary: 'Read the caller own account (ACC-11)' })
  @ApiOkResponse({ schema: { example: USER_PROFILE_EXAMPLE } })
  me(@CurrentAuth() auth: AuthContext) {
    return this.users.getMe(auth.userId);
  }

  @Patch('me')
  @ApiCookieAuth('access')
  @ApiOperation({ summary: 'Edit name, phone and preferred currency with full validation (ACC-09)' })
  @ApiOkResponse({
    description: 'The updated profile.',
    schema: { example: { ...USER_PROFILE_EXAMPLE, phone: '+201234567890', preferredCurrency: 'EGP' } },
  })
  update(@Body() dto: UpdateMeDto, @CurrentAuth() auth: AuthContext) {
    return this.users.updateMe(auth.userId, dto);
  }

  @Delete('me')
  @Roles('user')
  @HttpCode(200)
  @ApiCookieAuth('access')
  @ApiOperation({ summary: 'Deactivate the caller account and revoke every session (ACC-12)' })
  @ApiOkResponse({
    description: 'The account is deactivated and both cookies are cleared.',
    schema: { example: { success: true } },
  })
  async deactivate(@CurrentAuth() auth: AuthContext, @Res({ passthrough: true }) response: Response) {
    await this.users.deactivate(auth.userId);
    clearAuthCookies(response);
    return { success: true };
  }
}
