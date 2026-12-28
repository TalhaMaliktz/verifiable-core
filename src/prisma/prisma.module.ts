import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';

@Global() // Makes PrismaService available across all application modules.
@Module({
    providers: [PrismaService],
    exports: [PrismaService],
})
export class PrismaModule { }