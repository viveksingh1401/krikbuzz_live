/**
 * Fictional franchises and players for the simulated league. Any resemblance to real
 * people is coincidental. Each player: [name, role, batting, bowling, style].
 * role: bat | wk | ar | bowl ; style: pace | spin | null
 */
const raw = [
  {
    code: 'MUM', name: 'Mumbai Monsoons', color: '#1e6bd6', venue: 'Wankhede Stadium, Mumbai',
    players: [
      ['Aarav Kulkarni', 'bat', 82, 10, null], ['Rohan Deshpande', 'bat', 78, 12, null], ['Kabir Malhotra', 'bat', 85, 15, null],
      ['Siddharth Rane', 'wk', 74, 0, null], ['Tyler Brooks', 'ar', 72, 60, 'pace'], ['Nikhil Sawant', 'ar', 64, 63, 'spin'],
      ['Ishaan Patil', 'ar', 55, 66, 'pace'], ['Manav Joshi', 'bowl', 34, 74, 'spin'], ['Devendra Gaikwad', 'bowl', 24, 78, 'pace'],
      ['Liam Carter', 'bowl', 20, 80, 'pace'], ['Pranav Bhosle', 'bowl', 14, 75, 'pace'],
    ],
  },
  {
    code: 'CHE', name: 'Chennai Cyclones', color: '#e0a800', venue: 'M. A. Chidambaram Stadium, Chennai',
    players: [
      ['Karthik Raghavan', 'bat', 80, 8, null], ['Vignesh Subramanian', 'bat', 76, 10, null], ['Arjun Venkatesh', 'bat', 84, 20, null],
      ['Hari Prasad', 'wk', 73, 0, null], ['Daniel Fraser', 'ar', 71, 62, 'pace'], ['Surya Narayanan', 'ar', 62, 68, 'spin'],
      ['Balaji Krishnan', 'ar', 54, 64, 'pace'], ['Ashwath Iyer', 'bowl', 36, 79, 'spin'], ['Murali Sekar', 'bowl', 22, 76, 'pace'],
      ['Ben Holloway', 'bowl', 18, 81, 'pace'], ['Prakash Natarajan', 'bowl', 12, 72, 'spin'],
    ],
  },
  {
    code: 'BLR', name: 'Bengaluru Blazers', color: '#d62839', venue: 'M. Chinnaswamy Stadium, Bengaluru',
    players: [
      ['Varun Hegde', 'bat', 83, 6, null], ['Pratham Shetty', 'bat', 77, 14, null], ['Rahul Gowda', 'bat', 81, 18, null],
      ['Chirag Nayak', 'wk', 72, 0, null], ['Marcus Whitfield', 'ar', 75, 58, 'pace'], ['Akash Bhat', 'ar', 60, 67, 'spin'],
      ['Shreyas Rao', 'ar', 57, 63, 'pace'], ['Vinay Kamath', 'bowl', 30, 73, 'spin'], ['Abhay Kini', 'bowl', 21, 77, 'pace'],
      ['Josh Kendrick', 'bowl', 19, 79, 'pace'], ['Mohan Achar', 'bowl', 11, 71, 'spin'],
    ],
  },
  {
    code: 'KOL', name: 'Kolkata Comets', color: '#6a3fb5', venue: 'Eden Gardens, Kolkata',
    players: [
      ['Anirban Ghosh', 'bat', 79, 10, null], ['Debashish Sen', 'bat', 75, 12, null], ['Ritwik Chatterjee', 'bat', 83, 22, null],
      ['Arka Mukherjee', 'wk', 70, 0, null], ['Callum Reid', 'ar', 74, 61, 'pace'], ['Subhankar Dutta', 'ar', 63, 69, 'spin'],
      ['Rajdeep Bose', 'ar', 56, 62, 'pace'], ['Tanmoy Saha', 'bowl', 33, 76, 'spin'], ['Indranil Pal', 'bowl', 23, 75, 'pace'],
      ['Ethan Moore', 'bowl', 17, 80, 'pace'], ['Sayan Mondal', 'bowl', 13, 73, 'spin'],
    ],
  },
  {
    code: 'DEL', name: 'Delhi Thunder', color: '#1d3d8f', venue: 'Arun Jaitley Stadium, Delhi',
    players: [
      ['Aditya Khanna', 'bat', 81, 9, null], ['Raghav Bhatia', 'bat', 78, 11, null], ['Kunal Sethi', 'bat', 82, 16, null],
      ['Mayank Arora', 'wk', 71, 0, null], ['Oliver Grant', 'ar', 73, 63, 'pace'], ['Harsh Chawla', 'ar', 61, 66, 'spin'],
      ['Yuvraj Ahuja', 'ar', 58, 61, 'pace'], ['Tarun Batra', 'bowl', 31, 75, 'spin'], ['Navneet Grover', 'bowl', 25, 77, 'pace'],
      ['Sam Whitaker', 'bowl', 18, 79, 'pace'], ['Gaurav Malik', 'bowl', 12, 72, 'spin'],
    ],
  },
  {
    code: 'HYD', name: 'Hyderabad Hurricanes', color: '#f26b1d', venue: 'Rajiv Gandhi Intl. Stadium, Hyderabad',
    players: [
      ['Srikar Reddy', 'bat', 80, 7, null], ['Vamsi Krishna', 'bat', 76, 13, null], ['Anirudh Varma', 'bat', 84, 17, null],
      ['Sai Teja', 'wk', 72, 0, null], ['Ryan Fletcher', 'ar', 74, 60, 'pace'], ['Mahesh Goud', 'ar', 62, 67, 'spin'],
      ['Charan Naidu', 'ar', 55, 64, 'pace'], ['Rohit Chowdary', 'bowl', 32, 74, 'spin'], ['Pavan Yadav', 'bowl', 22, 78, 'pace'],
      ['Jack Thornton', 'bowl', 18, 81, 'pace'], ['Naveen Chary', 'bowl', 12, 71, 'spin'],
    ],
  },
  {
    code: 'PUN', name: 'Punjab Panthers', color: '#b5179e', venue: 'PCA Stadium, Mohali',
    players: [
      ['Harpreet Sandhu', 'bat', 81, 8, null], ['Gurveer Dhillon', 'bat', 77, 12, null], ['Jaskaran Brar', 'bat', 80, 19, null],
      ['Amandeep Sidhu', 'wk', 71, 0, null], ['Lucas Bennett', 'ar', 75, 59, 'pace'], ['Simranjit Grewal', 'ar', 61, 66, 'spin'],
      ['Navjot Bajwa', 'ar', 56, 63, 'pace'], ['Ravinder Cheema', 'bowl', 33, 74, 'spin'], ['Kuldeep Randhawa', 'bowl', 24, 77, 'pace'],
      ['Noah Sinclair', 'bowl', 19, 80, 'pace'], ['Parminder Toor', 'bowl', 13, 72, 'spin'],
    ],
  },
  {
    code: 'JAI', name: 'Jaipur Jaguars', color: '#e5007d', venue: 'Sawai Mansingh Stadium, Jaipur',
    players: [
      ['Vikram Shekhawat', 'bat', 80, 9, null], ['Aryan Choudhary', 'bat', 76, 11, null], ['Lakshya Mathur', 'bat', 83, 18, null],
      ['Dhruv Saxena', 'wk', 72, 0, null], ['Hamish Clarke', 'ar', 73, 62, 'pace'], ['Kunal Purohit', 'ar', 62, 68, 'spin'],
      ['Ajay Rathore', 'ar', 57, 62, 'pace'], ['Manish Bishnoi', 'bowl', 31, 76, 'spin'], ['Yashvardhan Singh', 'bowl', 23, 76, 'pace'],
      ['Connor Hayes', 'bowl', 18, 80, 'pace'], ['Tejas Meena', 'bowl', 12, 71, 'spin'],
    ],
  },
];

export const TEAMS = raw.map((t) => ({
  ...t,
  players: t.players.map(([name, role, bat, bowl, style]) => ({ name, role, bat, bowl, style })),
}));

export const TEAM_BY_CODE = Object.fromEntries(TEAMS.map((t) => [t.code, t]));
