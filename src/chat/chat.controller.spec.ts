import { Test, TestingModule } from '@nestjs/testing';
import { ChatController } from './chat.controller';
import { ChatService } from './chat.service';

describe('ChatController', () => {
  let controller: ChatController;
  let chatService: { processChatRequest: jest.Mock };

  beforeEach(async () => {
    chatService = {
      processChatRequest: jest.fn().mockResolvedValue({
        query: 'Meezan Islamic Fund return',
        answer: 'Grounded answer.',
        sourcesUsed: 1,
        citations: [],
        formattedCitations: [],
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [ChatController],
      providers: [{ provide: ChatService, useValue: chatService }],
    }).compile();

    controller = module.get<ChatController>(ChatController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('delegates askQuestion to ChatService.processChatRequest', async () => {
    const response = await controller.askQuestion({
      message: 'Meezan Islamic Fund return',
      documentIds: ['11111111-1111-4111-8111-111111111111'],
    });

    expect(chatService.processChatRequest).toHaveBeenCalledWith(
      'Meezan Islamic Fund return',
      ['11111111-1111-4111-8111-111111111111'],
    );
    expect(response.sourcesUsed).toBe(1);
  });
});
