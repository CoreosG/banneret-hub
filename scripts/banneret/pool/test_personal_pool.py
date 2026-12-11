import unittest
from unittest.mock import patch

from personal_pool import HOST, booking_action, current_modes, pool_view


class PersonalPoolTests(unittest.TestCase):
    def setUp(self):
        self.image = 'sha256:' + '0' * 64
        self.config = {'runner': {'images': {self.image: 'example.test/fixture'}, 'control': ['outside'],
                                  'time_limit': '2h', 'idle_limit': '20m'},
                       'limits': {'sandbox_slots': {'small': 1}}, 'sizes': {'small': {}}, 'warnings': {}}
        self.state = {'enabled': True, 'reported': 10, 'bookings': {}}
        self.launch = {'kind': 'launch', 'hostId': HOST, 'size': 'small', 'image': self.image}

    def test_requires_an_offered_mode_before_creating_offer(self):
        self.assertEqual(current_modes({'sign_ins': {'codex': '.codex'}}), ['inside', 'outside'])
        with self.assertRaisesRegex(ValueError, 'does not currently offer'):
            booking_action(self.config, self.state, {**self.launch, 'control': 'inside'}, 20)
        self.assertEqual(self.state['bookings'], {})
        accepted = booking_action(self.config, self.state, {**self.launch, 'control': 'outside'}, 20)
        self.assertEqual(accepted['state'], 'offered')
        with self.assertRaisesRegex(ValueError, 'slots for this size'):
            booking_action(self.config, self.state, {**self.launch, 'control': 'outside'}, 20)
        booking_action(self.config, self.state, {'kind': 'cancel', 'id': accepted['id']}, 20)
        self.assertTrue(self.state['bookings'][accepted['id']]['cancel'])

    def test_offline_and_removed_host_do_not_accept_new_bookings(self):
        with patch('personal_pool.time.time', return_value=200):
            self.assertFalse(pool_view(self.config, self.state)['hosts'][0]['reporting'])
        with self.assertRaisesRegex(ValueError, 'does not currently offer'):
            booking_action(self.config, self.state, {**self.launch, 'control': 'outside'}, 200)
        self.state['enabled'] = False
        self.assertEqual(pool_view(self.config, self.state)['hosts'], [])


if __name__ == '__main__':
    unittest.main()
