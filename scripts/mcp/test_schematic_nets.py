#!/usr/bin/env python3
"""Checks of the matcher that need no PDF and no board. python3 scripts/mcp/test_schematic_nets.py"""
import collections
import os
import random
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import schematic_nets as sn  # noqa: E402

FakePage = collections.namedtuple('FakePage', 'no lab parts sides trans attr')


def ic(ref, pins):
    """one side of an IC: {position: (number, name, wire)}"""
    return {'own': ref, 'side': 'L', 'stubs': {p: w for p, (_, _, w) in pins.items()},
            'cand': {-1: {p: n for p, (n, _, _) in pins.items()}}, 'names': {p: n for p, (_, n, _) in pins.items() if n}}


class Matching(unittest.TestCase):
    # a buck converter: IC1 drives L1, C1 on the output, R1 in a signal's line
    page = FakePage(
        1, {1: {'GND': 'port'}, 2: {'5V_MAIN': 'port'}, 3: {'PSW_EN': 'port'}},
        {'L1001': [{'kind': 'L', 'pins': [['1', 4], ['2', 2]]}], 'C1001': [{'kind': 'C', 'pins': [['1', 2], ['2', 1]]}],
         'R1001': [{'kind': 'R', 'pins': [['1', 3], ['2', 5]]}]},
        [ic('IC1001', {1: ('1', 'GND', 1), 2: ('2', 'SW', 4), 3: ('3', 'EN', 5), 4: ('4', 'TRIP', 6)})], [], {})
    parts = [['IC1001', 'top', '', [['1', 'GND'], ['2', 'Net1'], ['3', 'Net2'], ['4', 'Net5']]],
             ['L1001', 'top', '', [['1', 'Net3'], ['2', 'Net1']]], ['C1001', 'top', '', [['1', 'GND'], ['2', 'Net3']]],
             ['R1001', 'top', 'METAL CHIP 22(1005)', [['1', 'Net4'], ['2', 'Net2']]]]

    def names(self, derive):
        b = sn.Board(self.parts)
        s = sn.Schematic([self.page], b.pins, 'GND', {})
        m, votes, _, _ = sn.match(s, b.pins, 'GND')
        n = sn.Names(s, b, m, votes, {})
        if derive:
            n.derive()
        return n.name

    def test_labels_reach_nets_through_two_pin_parts(self):
        self.assertEqual(self.names(False), {'Net3': '5V_MAIN', 'Net4': 'PSW_EN'})

    def test_unlabelled_nets_are_named_after_what_they_are(self):
        self.assertEqual(self.names(True), {'Net3': '5V_MAIN', 'Net4': 'PSW_EN', 'Net1': '5V_MAIN_PHASE',
                                            'Net2': 'PSW_EN_R', 'Net5': 'IC1001_TRIP'})


class Numbers(unittest.TestCase):
    def test_backwards_and_swapped(self):
        self.assertEqual(sn.numbering([str(n) for n in range(1, 32)], 'reversed+0/31')('1'), '31')
        self.assertEqual(sn.numbering([f'{r}{c}' for r in 'ABCD' for c in range(1, 5)], 'swapped')('A3'), 'C1')

    def test_row_letters_go_on_after_y(self):
        self.assertEqual([sn.row_name(n) for n in (1, 20, 21, 40)], ['A', 'Y', 'AA', 'AY'])


class Order(unittest.TestCase):
    def test_no_rename_meets_a_name_in_use(self):
        random.seed(1)
        for _ in range(2000):
            nets = [f'n{i}' for i in range(random.randint(2, 8))]
            want = dict(zip(random.sample(nets, random.randint(1, len(nets))), random.sample(nets + ['x', 'y'], len(nets))))
            for b in nets:
                if b in want.values() and b not in want:
                    want[b] = b + '_OLD'
            used, name = set(nets), {b: b for b in nets}
            for a, b in sn.in_order(want, nets):
                self.assertIn(a, used)
                self.assertNotIn(b, used)
                used = used - {a} | {b}
                name[next(k for k in name if name[k] == a)] = b
            self.assertEqual(name, {b: want.get(b, b) for b in nets})

    def test_a_name_that_stays_taken_is_refused(self):
        with self.assertRaises(ValueError):
            sn.in_order({'a': 'b'}, ['a', 'b'])


if __name__ == '__main__':
    unittest.main()
