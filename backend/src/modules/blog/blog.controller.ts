import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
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
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentAuth, OptionalAuth, Public } from '../../common/auth/auth.decorators';
import type { AuthContext } from '../../common/auth/auth.decorators';
import { PageQueryDto } from '../../common/pagination/pagination';
import { MediaUpload } from '../media/media.module';
import { BlogService } from './blog.service';
import type { PostSummaryView } from './blog.service';
import { CreateCommentDto, CreatePostDto, PostListQueryDto, UpdatePostDto } from './dto/post.dto';
import type { UploadedFileLike } from './ports/media.port';

const POST_EXAMPLE: PostSummaryView = {
  id: '66f1c0a1b2c3d4e5f6071840',
  title: 'Three days in Kyoto',
  excerpt: 'The temples open early, and the light is worth it.',
  tags: ['japan', 'kyoto'],
  images: ['/uploads/posts/kyoto.png'],
  status: 'published',
  likeCount: 4,
  commentCount: 2,
  score: 6,
  author: { id: '66f1c0a1b2c3d4e5f6071801', name: 'Omar Abd El Hady' },
  createdAt: new Date('2026-11-19T09:00:00.000Z'),
  updatedAt: new Date('2026-11-19T09:00:00.000Z'),
};

/**
 * BLG-01..BLG-06 and BLG-10. The literal `/posts/mine` is declared before
 * `/posts/:id` (PLAN.md 8.9); published reads are public and cookie-free.
 */
@ApiTags('Blog')
@Controller('posts')
export class BlogController {
  constructor(private readonly blog: BlogService) {}

  @Post()
  @ApiCookieAuth('access')
  @ApiOperation({ summary: 'BLG-01: create a post as a draft or publish it' })
  @ApiCreatedResponse({ description: 'The post as stored, including its status and score.', schema: { example: POST_EXAMPLE } })
  @ApiBadRequestResponse({ description: 'VALIDATION_FAILED (title/body/tags/images)' })
  create(@Body() dto: CreatePostDto, @CurrentAuth() auth: AuthContext) {
    return this.blog.create(auth.userId, dto);
  }

  @Get()
  @Public()
  @ApiOperation({ summary: 'BLG-02, BLG-09: browse published posts; search by keyword or tag' })
  @ApiOkResponse({
    description: 'Published, visible posts of active authors, ordered by score then newest.',
    schema: { example: { data: [POST_EXAMPLE], meta: { page: 1, limit: 10, total: 1, totalPages: 1 } } },
  })
  list(@Query() query: PostListQueryDto) {
    return this.blog.listPublic(query);
  }

  @Get('mine')
  @ApiCookieAuth('access')
  @ApiOperation({ summary: 'BLG-03: list your own posts, drafts included' })
  @ApiOkResponse({
    description: 'The caller’s posts, newest first.',
    schema: { example: { data: [POST_EXAMPLE], meta: { page: 1, limit: 10, total: 1, totalPages: 1 } } },
  })
  mine(@Query() query: PageQueryDto, @CurrentAuth() auth: AuthContext) {
    return this.blog.listMine(auth.userId, query.page);
  }

  @Get(':id')
  @OptionalAuth()
  @ApiOperation({
    summary: 'BLG-02, BLG-03, GEN-10: read one post with its comments',
    description:
      'Published, visible posts are public. A draft or a hidden post is readable by its author and by an admin.',
  })
  @ApiOkResponse({ description: 'Title, author, date, body, tags, images, counts and comments.' })
  @ApiNotFoundResponse({ description: 'NOT_FOUND (absent, a draft or hidden post for other viewers, or a deactivated author)' })
  get(@Param('id') id: string, @CurrentAuth() auth: AuthContext | undefined) {
    return this.blog.getPublic(id, auth);
  }

  @Patch(':id')
  @ApiCookieAuth('access')
  @ApiOperation({ summary: 'BLG-04, BLG-08: edit your own post, including its tags and status' })
  @ApiOkResponse({ description: 'The updated post.' })
  @ApiBadRequestResponse({ description: 'VALIDATION_FAILED' })
  @ApiNotFoundResponse({ description: 'NOT_FOUND (absent or not yours)' })
  update(@Param('id') id: string, @Body() dto: UpdatePostDto, @CurrentAuth() auth: AuthContext) {
    return this.blog.update(auth.userId, id, dto);
  }

  @Delete(':id')
  @HttpCode(200)
  @ApiCookieAuth('access')
  @ApiOperation({ summary: 'BLG-04: delete your own post with its comments and likes' })
  @ApiOkResponse({ description: 'The post and its children are gone.', schema: { example: { success: true } } })
  @ApiNotFoundResponse({ description: 'NOT_FOUND (absent or not yours)' })
  async remove(@Param('id') id: string, @CurrentAuth() auth: AuthContext) {
    await this.blog.remove(auth.userId, id);
    return { success: true };
  }

  @Post(':id/comments')
  @ApiCookieAuth('access')
  @ApiOperation({ summary: 'BLG-05: comment on a published post' })
  @ApiCreatedResponse({ description: 'The comment and its author.' })
  @ApiBadRequestResponse({ description: 'VALIDATION_FAILED (body is 1-500 characters)' })
  @ApiNotFoundResponse({ description: 'NOT_FOUND (absent, a draft or hidden)' })
  comment(
    @Param('id') id: string,
    @Body() dto: CreateCommentDto,
    @CurrentAuth() auth: AuthContext,
  ) {
    return this.blog.addComment(auth.userId, id, dto);
  }

  @Post(':id/like')
  @ApiCookieAuth('access')
  @ApiOperation({ summary: 'BLG-06: like a post once' })
  @ApiCreatedResponse({ description: 'The new like count.', schema: { example: { liked: true, likeCount: 5 } } })
  @ApiConflictResponse({ description: 'DUPLICATE (already liked)' })
  @ApiNotFoundResponse({ description: 'NOT_FOUND' })
  like(@Param('id') id: string, @CurrentAuth() auth: AuthContext) {
    return this.blog.like(auth.userId, id);
  }

  @Delete(':id/like')
  @ApiCookieAuth('access')
  @ApiOperation({ summary: 'BLG-06: remove your like' })
  @ApiOkResponse({ description: 'The new like count.', schema: { example: { liked: false, likeCount: 4 } } })
  @ApiNotFoundResponse({ description: 'NOT_FOUND (no like to remove)' })
  unlike(@Param('id') id: string, @CurrentAuth() auth: AuthContext) {
    return this.blog.unlike(auth.userId, id);
  }

  @Post(':id/images')
  @UseInterceptors(MediaUpload())
  @ApiCookieAuth('access')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'BLG-10, GEN-08: attach an image to your post (JPEG/PNG, 5 MB)' })
  @ApiBody({
    description: 'One image in the field named “file”.',
    schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } },
  })
  @ApiCreatedResponse({
    description: 'The stored image and the post’s image list.',
    schema: { example: { url: '/uploads/kyoto.png', mime: 'image/png', sizeBytes: 12034, images: ['/uploads/kyoto.png'] } },
  })
  @ApiBadRequestResponse({ description: 'VALIDATION_FAILED or UPLOAD_REJECTED (type, size, or the 5-image cap)' })
  @ApiNotFoundResponse({ description: 'NOT_FOUND (absent or not yours)' })
  addImage(
    @Param('id') id: string,
    @UploadedFile() file: UploadedFileLike | undefined,
    @CurrentAuth() auth: AuthContext,
  ) {
    return this.blog.addImage(auth.userId, id, file);
  }

  @Delete(':id/images/:imageId')
  @ApiCookieAuth('access')
  @ApiOperation({ summary: 'BLG-10: remove one image from your post (imageId is the URL, encoded)' })
  @ApiParam({ name: 'imageId', example: '%2Fuploads%2Fkyoto.png' })
  @ApiOkResponse({ description: 'The remaining images.', schema: { example: { images: [] } } })
  @ApiNotFoundResponse({ description: 'NOT_FOUND (absent, not yours, or no such image)' })
  removeImage(
    @Param('id') id: string,
    @Param('imageId') imageId: string,
    @CurrentAuth() auth: AuthContext,
  ) {
    return this.blog.removeImage(auth.userId, id, imageId);
  }
}

/**
 * BLG-08's two tag reads. They are public, and `/tags` is a convenience the
 * plan lists outside section 8 but inside this lane's endpoints.
 */
@ApiTags('Blog')
@Controller('tags')
export class TagsController {
  constructor(private readonly blog: BlogService) {}

  @Get()
  @Public()
  @ApiOperation({ summary: 'BLG-08: list tags used by published posts, most used first' })
  @ApiOkResponse({
    description: 'The tag list with how many published posts carry each.',
    schema: { example: { data: [{ tag: 'kyoto', postCount: 3 }], meta: { page: 1, limit: 10, total: 1, totalPages: 1 } } },
  })
  list(@Query() query: PageQueryDto) {
    return this.blog.listTags(query.page);
  }

  @Get(':tag/posts')
  @Public()
  @ApiOperation({ summary: 'BLG-08: list published posts carrying one tag' })
  @ApiOkResponse({
    description: 'Posts that carry the tag, ordered by score then newest.',
    schema: { example: { data: [POST_EXAMPLE], meta: { page: 1, limit: 10, total: 1, totalPages: 1 } } },
  })
  posts(@Param('tag') tag: string, @Query() query: PostListQueryDto) {
    return this.blog.listPublic({ ...query, tag });
  }
}

/** BLG-12: the public author page. Public itineraries wait on P8 (ITN-20). */
@ApiTags('Blog')
@Controller('authors')
export class AuthorsController {
  constructor(private readonly blog: BlogService) {}

  @Get(':id')
  @Public()
  @ApiOperation({
    summary: 'BLG-12: public author page with their published posts and public itineraries',
    description: 'Only public, non-hidden itineraries of an active author are listed, newest update first.',
  })
  @ApiOkResponse({
    description: 'Name, join date, published posts and public itineraries.',
    schema: {
      example: {
        id: '66f1c0a1b2c3d4e5f6071801',
        name: 'Omar Abd El Hady',
        joinedAt: '2026-11-17T10:00:00.000Z',
        posts: { data: [POST_EXAMPLE], meta: { page: 1, limit: 10, total: 1, totalPages: 1 } },
        publicItineraries: {
          data: [
            {
              id: '66f1c0a1b2c3d4e5f6071842',
              title: 'Three days in Kyoto',
              countries: ['JP'],
              startDate: '2026-12-01',
              updatedAt: '2026-11-20T10:00:00.000Z',
            },
          ],
          meta: { page: 1, limit: 10, total: 1, totalPages: 1 },
        },
      },
    },
  })
  @ApiNotFoundResponse({ description: 'NOT_FOUND (no such user, or deactivated)' })
  get(@Param('id') id: string, @Query() query: PageQueryDto) {
    return this.blog.authorPage(id, query);
  }
}
