import { QuestionPackId } from '../config/gameConfig';

export interface QuestionPackOption {
  id: QuestionPackId;
  label: string;
  description: string;
}

export const QUESTION_PACKS: QuestionPackOption[] = [
  {
    id: 'world-geo',
    label: 'Thế giới & Địa danh',
    description: 'Quốc gia, thủ đô, kỳ quan nổi tiếng và các tiểu bang.',
  },
  {
    id: 'science-nature',
    label: 'Khoa học & Tự nhiên',
    description: 'Nguyên tố hóa học, động vật, vũ trụ, trái cây và đá quý.',
  },
  {
    id: 'culture',
    label: 'Văn hóa & Nghệ thuật',
    description: 'Nhạc cụ, thần thoại, trường phái hội họa và ẩm thực thế giới.',
  },
  {
    id: 'sports',
    label: 'Thể thao & Trò chơi',
    description: 'Môn thi đấu Olympic, võ thuật và các board game kinh điển.',
  },
  {
    id: 'tech',
    label: 'Công nghệ & Lập trình',
    description: 'Ngôn ngữ lập trình, hệ điều hành và các hãng công nghệ lớn.',
  },
];
